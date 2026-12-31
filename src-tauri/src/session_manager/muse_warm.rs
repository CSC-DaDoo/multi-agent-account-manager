//! Local webpage admission. A waiter owns no page and never submits a message.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum OpenKind {
  Switch(u64), Attach(u64), Group, Extra, Manual, Hover, Startup, Refill,
  RestoreForeground(u64), Restore,
}

impl OpenKind {
  fn automatic(self) -> bool {
    matches!(self, Self::Startup | Self::Refill | Self::Hover | Self::Restore | Self::RestoreForeground(_))
  }

  fn enabled(self, settings: &crate::storage::MuseWarmSettings, uuid: &str) -> bool {
    if matches!(self, Self::RestoreForeground(_)) { return true; }
    if self.automatic() && settings.paused.iter().any(|s| s == uuid) { return false; }
    match self {
      Self::Hover => settings.hover,
      Self::Startup => settings.startup,
      Self::Refill => settings.refill,
      _ => true,
    }
  }
}

#[derive(Debug)]
pub(super) struct Waiter {
  pub(super) key: AccountKey,
  kind: OpenKind,
  pub(super) reason: &'static str,
}

// Read only task indicators. No chat text, file contents or URLs leave the page.
const WEB_TASK_JS: &str = include_str!("muse_web_task.js");

fn probe_reason(result: Option<&serde_json::Value>) -> Option<&'static str> {
  match result.and_then(|v| v.get("task")).and_then(|s| s.as_str()) {
    Some("idle") => None,
    Some("upload") => Some("网页上传中"),
    Some("generate") => Some("网页生成中"),
    Some("reply") => Some("网页等待回复或回执"),
    _ => Some("网页任务状态待确认"),
  }
}

impl SessionManager {
  pub(crate) async fn refresh_muse_web_tasks(&self, app: &AppHandle) {
    let views = {
      let mut locked = self.inner.lock().await;
      locked.warm_pool.iter_mut().filter_map(|(key, entry)| {
        if !key.provider_id.is_muse() { return None; }
        if entry.popup_label.as_ref().is_some_and(|label| app.get_webview_window(label).is_none()) {
          entry.popup_label = None;
          entry.popup_lease = None;
        }
        if !entry.paint_ready || entry.suspended.load(Ordering::SeqCst) { return None; }
        let epoch = entry.load_gen.load(Ordering::SeqCst);
        Some((key.clone(), entry.view_instance_id, epoch, entry.webview_label.clone()))
      }).collect::<Vec<_>>()
    };
    let results = futures_util::future::join_all(views.into_iter().map(|(key, vid, epoch, label)| async move {
      let result = if let Some(wv) = app.get_webview(&label) {
        tokio::time::timeout(std::time::Duration::from_millis(1200),
          Self::eval_json_callback(&wv, WEB_TASK_JS)).await.ok().flatten()
      } else { None };
      (key, vid, epoch, probe_reason(result.as_ref()))
    })).await;
    let mut locked = self.inner.lock().await;
    for (key, vid, epoch, reason) in results {
      if let Some(entry) = locked.warm_pool.get_mut(&key) {
        if entry.view_instance_id == vid {
          let previous_task = entry.web_task;
          entry.web_task = if entry.load_gen.load(Ordering::SeqCst) == epoch { reason }
            else { Some("网页重新加载中") };
          if previous_task.is_some() && entry.web_task.is_none() {
            entry.last_used_ms = now_ms();
          }
        }
      }
    }
  }

  // Foreground is allowed to become background at switch time. Outstanding
  // work and explicit pins stay protected even when the active slot changes.
  pub(super) fn warm_task_reason(
    state: &InnerState, key: &AccountKey, busy: &HashSet<AccountKey>,
  ) -> Option<&'static str> {
    let e = state.warm_pool.get(key)?;
    if e.popup_label.is_some() { return Some("等待授权窗口关闭"); }
    if e.pending_downloads.lock().map_or(true, |d| !d.is_empty()) { return Some("下载中"); }
    if state.in_flight_group_members.keys().any(|k| base_account_key(k) == *key) { return Some("群聊进行中"); }
    if busy.contains(key) { return Some("聊天、授权或回执待处理"); }
    if !e.paint_ready { return Some("网页加载中"); }
    e.web_task
  }

  pub(super) fn warm_reason(
    state: &InnerState, key: &AccountKey, busy: &HashSet<AccountKey>, include_foreground: bool,
  ) -> Option<&'static str> {
    if include_foreground && state.active_slot.as_ref().is_some_and(|s| s.account_key == *key) {
      return Some("前台使用中");
    }
    if state.desktop_extra_webviews.iter().any(|(k, ..)| k == key) { return Some("多窗口使用中"); }
    if key.provider_id.is_muse() && state.store.settings.muse_warm.pinned.contains(&key.uuid) {
      return Some("已固定");
    }
    Self::warm_task_reason(state, key, busy)
  }

  pub(super) fn can_force_muse_release(state: &InnerState, key: &AccountKey, busy: &HashSet<AccountKey>) -> bool {
    state.warm_pool.get(key).is_some_and(|e| {
      e.web_task.is_some() && e.web_task == Self::warm_reason(state, key, busy, true)
    })
  }

  pub(super) fn idle_reclaim_targets(state: &InnerState, now: u64, busy: &HashSet<AccountKey>) -> Vec<AccountKey> {
    let settings = &state.store.settings;
    let limit_ms = u64::from(settings.idle_reclaim_mins) * 60_000;
    if limit_ms == 0 { return Vec::new(); }
    let floor = usize::from(settings.muse_warm.idle_floor).min(Self::effective_max_warm_views(settings));
    let mut idle: Vec<_> = state.warm_pool.iter()
      .filter(|(key, entry)| entry.last_used_ms > 0 && !Self::muse_warm_protected(state, key, busy))
      .map(|(key, entry)| (entry.last_used_ms, entry.view_instance_id, key.clone())).collect();
    idle.sort_by_key(|(last, id, _)| (*last, *id));
    let count = idle.len().saturating_sub(floor);
    idle.into_iter().take(count)
      .filter(|(last, ..)| now.saturating_sub(*last) >= limit_ms)
      .map(|(_, _, key)| key).collect()
  }

  pub(super) fn admission_plan(state: &InnerState, key: &AccountKey, kind: OpenKind)
    -> Result<Vec<AccountKey>, &'static str> {
    let switching = matches!(kind, OpenKind::Switch(_));
    let busy = Self::group_needs_auth_members(state);
    let active = state.active_slot.as_ref().map(|s| &s.account_key);
    if switching && active != Some(key)
      && active.and_then(|k| state.warm_pool.get(k)).is_some_and(|e| e.popup_label.is_some()) {
      return Err("当前账号正在授权，请完成授权或关闭弹窗");
    }
    if switching && state.store.accounts.iter().find(|a| a.uuid == key.uuid && a.provider_id == key.provider_id)
      .is_some_and(Self::uses_native_direct_stage) {
      if let Some(reason) = Self::warm_task_reason(state, key, &busy) { return Err(reason); }
      return Ok(Vec::new());
    }
    let mut victims = Vec::new();
    let mut idle = Vec::new();
    let isolated = state.store.settings.isolate_same_proxy_keep_alive;
    let group = Self::proxy_group_for_key(state, key);
    for (other, entry) in &state.warm_pool {
      if other == key { continue; }
      let protected = Self::warm_reason(state, other, &busy, !switching).is_some();
      if isolated && Self::proxy_group_for_key(state, other) == group {
        if protected || kind.automatic() { return Err("同代理页面仍在使用"); }
        victims.push(other.clone());
      } else if !protected && !kind.automatic() {
        idle.push((entry.last_used_ms, other.clone()));
      }
    }
    let limit = Self::effective_max_warm_views(&state.store.settings);
    let wanted = state.warm_pool.len() + usize::from(!state.warm_pool.contains_key(key));
    let need = wanted.saturating_sub(limit + victims.len());
    if need > idle.len() { return Err("预热池已满，暂无可释放的空闲页"); }
    idle.sort_by_key(|x| x.0);
    victims.extend(idle.into_iter().take(need).map(|(_, k)| k));
    Ok(victims)
  }

  // Keep the mutex until the caller has reserved the slot. Between attempts
  // hold no lock, and discard cancelled waiters via weak references.
  pub(super) async fn admit_muse_view<'a>(
    &'a self, app: &AppHandle, key: &AccountKey, kind: OpenKind,
  ) -> Result<tokio::sync::MutexGuard<'a, InnerState>, String> {
    if !key.provider_id.is_muse() { return Ok(self.inner.lock().await); }
    let start = tokio::time::Instant::now();
    let mut waiting: Option<Arc<Waiter>> = None;
    let max_seconds = if kind.automatic() { 30 } else { 120 };
    loop {
      self.refresh_muse_web_tasks(app).await;
      let mut state = self.inner.lock().await;
      state.muse_waiters.retain(|w| w.strong_count() > 0);
      if let OpenKind::Switch(seq) | OpenKind::Attach(seq) | OpenKind::RestoreForeground(seq) = kind {
        if self.current_seq.load(Ordering::SeqCst) != seq { return Err("已取消先前的切换请求".into()); }
      }
      let account = state.store.accounts.iter().find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
        .ok_or("账号已移除，已取消排队")?;
      if !kind.enabled(&state.store.settings.muse_warm, &key.uuid)
        || state.store.pending_cleanup.contains(key) || !state.conflicts.is_empty()
        || (matches!(kind, OpenKind::Extra) && (state.desktop_extra_blocked ||
            !state.desktop_extra_webviews.iter().any(|(k, ..)| k == key)))
        || (kind.automatic() && state.active_group_id.is_some())
        || (!matches!(kind, OpenKind::Switch(_) | OpenKind::Attach(_) | OpenKind::Group | OpenKind::RestoreForeground(_)) &&
            (Self::uses_native_direct_stage(account) || account.auth_state != AuthState::Authenticated)) {
        return Err("账号或设置已变化，已取消排队".into());
      }
      Self::resolve_account_effective_proxy(&state.store, account)?;
      let earlier = state.muse_waiters.iter().filter_map(|w| w.upgrade())
        .take_while(|w| !waiting.as_ref().is_some_and(|me| Arc::ptr_eq(me, w)))
        .any(|w| w.kind == kind && w.key != *key && Self::admission_plan(&state, &w.key, kind).is_ok());
      let decision = if earlier { Err("前面的请求正在打开网页") }
        else { Self::admission_plan(&state, key, kind) };
      let reason = match decision {
        Ok(victims) => {
          for k in victims {
            if let Some(entry) = state.warm_pool.remove(&k) { Self::close_warm_entry(app, entry); }
          }
          return Ok(state);
        }
        // A route restoration is opportunistic. A new user selection or a
        // busy pool must not leave an old request waiting for a later slot.
        Err(reason) if matches!(kind, OpenKind::Restore | OpenKind::RestoreForeground(_)) => return Err(reason.into()),
        Err(reason) => reason,
      };
      if start.elapsed().as_secs() >= max_seconds {
        return Err(format!("{reason}，排队超时，未提交新任务"));
      }
      if waiting.is_none() {
        if kind.automatic() && state.muse_waiters.iter().filter_map(|w| w.upgrade()).any(|w| w.key == *key) {
          return Err("该账号已在排队".into());
        }
        let ticket = Arc::new(Waiter { key: key.clone(), kind, reason });
        state.muse_waiters.push(Arc::downgrade(&ticket));
        waiting = Some(ticket);
        let mut snap = Self::snapshot_from_locked(&state);
        snap.notice = Some(format!("{reason}，网页排队中，最长等待 {max_seconds} 秒"));
        drop(state);
        self.emit_snapshot(app, &snap);
      } else { drop(state); }
      tokio::time::sleep(std::time::Duration::from_millis(if kind.automatic() { 2500 } else { 850 })).await;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn automatic_triggers_and_manual_opening_are_independent() {
    for flags in 0..16 {
      let settings = crate::storage::MuseWarmSettings {
        startup: flags & 1 != 0, hover: flags & 2 != 0,
        refill: flags & 4 != 0, keep_on_switch: flags & 8 != 0, ..Default::default()
      };
      assert_eq!(OpenKind::Startup.enabled(&settings, "a"), flags & 1 != 0);
      assert_eq!(OpenKind::Hover.enabled(&settings, "a"), flags & 2 != 0);
      assert_eq!(OpenKind::Refill.enabled(&settings, "a"), flags & 4 != 0);
      for manual in [OpenKind::Manual, OpenKind::Switch(1)] {
        assert!(manual.enabled(&settings, "a"));
      }
    }
  }
  #[test]
  fn route_restoration_never_evicts_and_background_respects_pause() {
    let mut prefs = crate::storage::MuseWarmSettings::default();
    assert!(OpenKind::Restore.automatic());
    assert!(OpenKind::RestoreForeground(8).automatic());
    assert!(OpenKind::Restore.enabled(&prefs, "a"));
    prefs.paused.push("a".into());
    assert!(!OpenKind::Restore.enabled(&prefs, "a"));
    assert!(OpenKind::RestoreForeground(8).enabled(&prefs, "a"));
    assert!(!OpenKind::Manual.automatic());
    assert!(OpenKind::Manual.enabled(&prefs, "a"));
  }
  #[test]
  fn only_explicit_web_idle_is_releasable() {
    assert!(probe_reason(None).is_some());
    for task in ["generate", "upload", "reply", "unknown"] {
      assert!(probe_reason(Some(&serde_json::json!({"task":task}))).is_some());
    }
    assert_eq!(probe_reason(Some(&serde_json::json!({"task":"idle"}))), None);
  }
  #[test]
  fn disabled_or_paused_automatic_waiters_cannot_resume() {
    let mut s = crate::storage::MuseWarmSettings::default();
    assert!(!OpenKind::Startup.enabled(&s, "a"));
    s.hover = true;
    s.paused.push("a".to_string());
    assert!(!OpenKind::Hover.enabled(&s, "a"));
    assert!(OpenKind::Hover.enabled(&s, "b"));
    assert!(OpenKind::Manual.enabled(&s, "a"));
  }
}
