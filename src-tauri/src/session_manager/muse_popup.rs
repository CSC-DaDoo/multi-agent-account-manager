use super::*;

// The opener owns the sole sender. Replacing or dropping that sender revokes
// every callback before asynchronous window destruction finishes.
#[derive(Clone)]
pub(super) struct PopupGuard {
  pub(super) login: LoginVersion,
  revoked: tokio::sync::watch::Receiver<()>,
  closed: Arc<AtomicBool>,
}

impl PopupGuard {
  pub(super) fn new(login: LoginVersion) -> (Self, tokio::sync::watch::Sender<()>) {
    let (lease, revoked) = tokio::sync::watch::channel(());
    (Self { login, revoked, closed: Arc::new(AtomicBool::new(false)) }, lease)
  }

  pub(super) fn live(&self) -> bool {
    !self.closed.load(Ordering::SeqCst) && self.login.route.is_current() && self.revoked.has_changed().is_ok()
  }

  pub(super) fn close(&self) {
    self.closed.store(true, Ordering::SeqCst);
  }
}

impl SessionManager {
  // Never hold the session mutex through a native window call. The UI thread
  // must also never wait on an async operation which needs the UI thread.
  pub(super) fn opener_login(&self, key: &AccountKey, view: u64) -> Option<LoginVersion> {
    let locked = self.inner.try_lock().ok()?;
    let entry = locked.warm_pool.get(key)?;
    let login = Self::login_version(&locked, key);
    (entry.account_key == *key && entry.view_instance_id == view && view != 0
      && entry.alive_flag.load(Ordering::SeqCst) && Self::same_login(&locked, key, &login))
      .then_some(login)
  }

  pub(super) fn report_profile_error(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, view: u64) {
    let (mgr, app, key) = (Arc::clone(self), app.clone(), key.clone());
    tauri::async_runtime::spawn(async move {
      let snap = {
        let mut locked = mgr.inner.lock().await;
        if !Self::is_view_instance_valid(&locked, &key, view) { return; }
        let alias = locked.store.accounts.iter().find(|a| a.uuid == key.uuid && a.provider_id == key.provider_id)
          .map(|a| a.alias.as_str()).unwrap_or("当前账号");
        locked.notice = Some(format!("无法核对「{alias}」的网页资料或登录状态，已阻止加载，请重新打开该账号。"));
        Self::snapshot_from_locked(&locked)
      };
      mgr.emit_snapshot(&app, &snap);
    });
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) fn bind_muse_popup(
    self: &Arc<Self>, app: &AppHandle, window: &tauri::WebviewWindow, key: &AccountKey,
    view: u64, expected_dir: &Path, mut guard: PopupGuard, lease: tokio::sync::watch::Sender<()>,
  ) -> bool {
    use futures_util::FutureExt;
    let label = window.label().to_string();
    let wv: &tauri::Webview = window.as_ref();
    let Ok(uuid) = Uuid::parse_str(&key.uuid) else { return false; };
    // Wry calls us on its main thread. Tauri dispatches with_webview inline on
    // this thread. Never release the blank window to NewWindowRequested until
    // its actual native profile has been read back successfully.
    if !matches!(platform::verify_desktop_profile_binding(wv, uuid, expected_dir).now_or_never(), Some(Ok(()))) {
      return false;
    }
    {
      let Ok(mut locked) = self.inner.try_lock() else { return false; };
      if !Self::is_view_visible_for_popup(&self.active_view_id, &self.visible_extra_view_ids, view)
        || !Self::same_login(&locked, key, &guard.login)
        || locked.app_data_dir.join("profiles").join(&key.uuid) != expected_dir
      { return false; }
      let Some(entry) = locked.warm_pool.get_mut(key) else { return false; };
      if entry.view_instance_id != view || entry.account_key != *key || !entry.alive_flag.load(Ordering::SeqCst) {
        return false;
      }
      entry.popup_label = Some(label.clone());
      entry.popup_lease = Some(lease);
    }
    let close_guard = guard.clone();
    let (mgr, owner, id) = (Arc::downgrade(self), key.clone(), label.clone());
    window.on_window_event(move |event| {
      if matches!(event, tauri::WindowEvent::Destroyed | tauri::WindowEvent::CloseRequested { .. }) {
        close_guard.close();
        let (mgr, owner, id) = (mgr.clone(), owner.clone(), id.clone());
        tauri::async_runtime::spawn(async move {
          let Some(mgr) = mgr.upgrade() else { return; };
          let mut locked = mgr.inner.lock().await;
          if let Some(entry) = locked.warm_pool.get_mut(&owner) {
            if entry.view_instance_id == view && entry.popup_label.as_ref() == Some(&id) {
              entry.popup_label = None;
              entry.popup_lease = None;
              entry.captured_identity_hint = None;
            }
          }
        });
      }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let _ = guard.revoked.changed().await;
      if let Some(pw) = app.get_webview_window(&label) {
        #[cfg(target_os = "macos")]
        platform::detach_macos_popup_navigation_delegate(&pw);
        let _ = pw.close();
      }
    });
    true
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn revoked_popup_does_not_affect_sibling_or_replacement() {
    fn open() -> (PopupGuard, tokio::sync::watch::Sender<()>) {
      let account = AccountKey { provider_id: ProviderId::muse(), uuid: Uuid::new_v4().to_string() };
      PopupGuard::new(LoginVersion {
        route: crate::proxy_bridge::account_route_guard(&account.uuid), account,
        generation: 1, auth_time: Some(5),
      })
    }
    let (first, owner) = open();
    let (second, _other) = open();
    let (replacement, _new_owner) = PopupGuard::new(first.login.clone());
    assert!(first.live());
    drop(owner);
    assert!(!first.live());
    assert!(replacement.live() && second.live());
    let queued = replacement.clone();
    replacement.close();
    assert!(!queued.live());
    assert!(second.live());
    crate::proxy_bridge::invalidate_account_route(&second.login.account.uuid);
    assert!(!second.live());
  }
}
