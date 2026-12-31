use super::*;

impl SessionManager {
  // A pending deletion survives a crash. Never accept a path or an arbitrary
  // account from the UI; the persisted queue is the source of truth.
  pub(super) fn cleanup_ownership(state: &InnerState, key: &AccountKey) -> Result<bool, String> {
    if normalize_uuid(&key.uuid).as_ref() != Some(&key.uuid) || !state.store.pending_cleanup.contains(key) {
      return Err("未找到匹配的待清理记录".into());
    }
    if state.store.pending_cleanup.iter().any(|k| k != key && k.uuid.eq_ignore_ascii_case(&key.uuid))
      || !state.conflicts.is_empty() {
      return Err("账号资料归属冲突，已暂停清理".into());
    }
    if state.cookie_writers.get(key).and_then(|w| w.upgrade()).is_some() {
      return Err("账号登录资料仍在写入，稍后自动重试".into());
    }
    let mut retained = false;
    for owner in state.store.accounts.iter().filter(|a| a.uuid.eq_ignore_ascii_case(&key.uuid)) {
      // Clearing a session keeps its logged-out account, unlike an account removal.
      if owner.provider_id != key.provider_id || retained ||
        (key.provider_id.is_muse() && owner.auth_state != AuthState::LoggedOut) {
        return Err("资料目录已被其他账号或新的登录使用，未清理".into());
      }
      retained = true;
    }
    if state.active_slot.as_ref().is_some_and(|s| s.account_key.uuid == key.uuid) {
      return Err("资料正在前台使用".into());
    }
    #[cfg(desktop)]
    if state.warm_pool.keys().any(|k| k.uuid == key.uuid) {
      return Err("网页仍在使用该目录，请先关闭网页".into());
    }
    Ok(!retained)
  }

  #[cfg(desktop)]
  pub(super) fn ensure_muse_removal_idle(&self, state: &InnerState, keys: &HashSet<AccountKey>) -> Result<(), String> {
    let busy = Self::group_needs_auth_members(state);
    let direct = self.direct_inflight_cancels.lock().map_err(|_| "无法读取在途任务")?;
    let protocol = self.in_flight_protocol_muse.lock().map_err(|_| "无法读取协议任务")?;
    for k in keys.iter().filter(|k| k.provider_id.is_muse()) {
      let Some(account) = state.store.accounts.iter().find(|a| a.provider_id == k.provider_id && a.uuid == k.uuid)
        else { return Err("所选账号已变化，请重新选择".into()); };
      if state.store.accounts.iter().any(|a| a.uuid.eq_ignore_ascii_case(&k.uuid) && a.provider_id != k.provider_id)
        || state.store.pending_cleanup.iter().any(|p| p.uuid.eq_ignore_ascii_case(&k.uuid)) {
        return Err("资料归属冲突或目录待清理，请先处理原记录".into());
      }
      if state.cookie_writers.get(k).and_then(|w| w.upgrade()).is_some() {
        return Err("账号正在更新登录资料，请等待完成后再移除".into());
      }
      let reason = Self::warm_task_reason(state, k, &busy).or_else(|| {
        (busy.contains(k) || protocol.contains_key(k)
          || direct.keys().any(|(p, uuid, _)| p == &k.provider_id && uuid == &k.uuid)
          || state.in_flight_group_members.keys().any(|member| base_account_key(member) == *k))
          .then_some("聊天、授权或回执仍待处理")
      });
      if let Some(reason) = reason {
        return Err(format!("「{}」{}，请先完成或停止任务。本次未移除账号。", account.alias, reason));
      }
    }
    Ok(())
  }

  pub(super) async fn cleanup_one(&self, app: &AppHandle, key: &AccountKey) -> Result<(), String> {
    let _serial = self.cleanup_serial.lock().await;
    let ownership = {
      let state = self.inner.lock().await;
      Self::cleanup_ownership(&state, key)
    };
    let result = match ownership {
      Ok(clear_credentials) => self.delete_profile_for_key_inner(app, key, clear_credentials).await,
      Err(e) => Err(e),
    };
    let mut state = self.inner.lock().await;
    if !state.store.pending_cleanup.contains(key) { return Ok(()); }
    let outcome = result.and_then(|_| {
      state.store.pending_cleanup.retain(|k| k != key);
      if let Err(e) = state.persist_metadata() {
        state.store.pending_cleanup.push(key.clone());
        return Err(format!("目录已移除，待清理记录保存失败，请重试。{e}"));
      }
      Ok(())
    });
    match &outcome {
      Ok(()) => { state.cleanup_errors.remove(key); }
      Err(e) => { state.cleanup_errors.insert(key.clone(), e.clone()); }
    }
    outcome
  }

  pub async fn retry_muse_cleanup(&self, app: &AppHandle, raw_uuid: &str) -> Result<ManagerSnapshot, String> {
    let key = AccountKey { provider_id: ProviderId::muse(), uuid: normalize_uuid(raw_uuid).ok_or("无效账号")? };
    if !self.inner.lock().await.store.pending_cleanup.contains(&key) { return Err("待清理记录已变化，请刷新".into()); }
    let result = self.cleanup_one(app, &key).await;
    let mut snap = self.get_snapshot().await;
    snap.notice = Some(match result {
      Ok(()) => "该账号的本机资料目录已清理".into(),
      Err(e) => format!("目录仍待清理。{e}"),
    });
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }
}
