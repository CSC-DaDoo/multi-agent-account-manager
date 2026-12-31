use super::*;
use std::sync::{Mutex as StdMutex, OnceLock};

type Switches = HashMap<String, bool>;
static SWITCHES: OnceLock<StdMutex<Switches>> = OnceLock::new();

fn switches() -> std::sync::MutexGuard<'static, Switches> {
  SWITCHES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn paused(uuid: &str) -> bool { switches().contains_key(uuid) }

struct Transition(String);
impl Transition {
  fn start(uuid: &str) -> Result<Self, String> {
    let mut pending = switches();
    if pending.get(uuid) == Some(&true) { return Err("该账号正在验证网络，请稍候。".into()); }
    pending.insert(uuid.to_owned(), true);
    Ok(Self(uuid.to_owned()))
  }

  fn finish(mut self) {
    switches().remove(&self.0);
    self.0.clear();
  }
}
impl Drop for Transition {
  fn drop(&mut self) {
    // Fail closed if a sidecar restore fails or a switch is interrupted.
    if !self.0.is_empty() { switches().insert(self.0.clone(), false); }
  }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteTask {
  pub(super) label: String,
  stop_id: Option<String>,
  lookup_group: Option<String>,
  lookup_message: Option<String>,
}

impl RouteTask {
  fn busy(label: impl Into<String>) -> Self {
    Self { label: label.into(), stop_id: None, lookup_group: None, lookup_message: None }
  }
}

fn task_label(status: GroupReplyStatus, uncertain: bool) -> Option<&'static str> {
  use GroupReplyStatus::*;
  match status {
    Queued => Some("等待执行"),
    Sending => Some("发送或上传中"),
    Streaming => Some("正在生成"),
    WaitingApproval => Some("等待授权"),
    Reconciling => Some("正在核对回执"),
    Error if uncertain => Some("回执未确认，请查询原任务"),
    _ => None,
  }
}

fn same_route(a: &AccountRecord, b: &AccountRecord) -> bool {
  a.proxy_url == b.proxy_url && a.proxy_pool_id == b.proxy_pool_id
    && a.proxy_pool_node_id == b.proxy_pool_node_id && a.proxy_via_relay == b.proxy_via_relay
    && a.proxy_relay_url == b.proxy_relay_url && a.proxy_skip_system_proxy == b.proxy_skip_system_proxy
    && a.proxy_session_nonce == b.proxy_session_nonce
}

impl SessionManager {
  pub(super) fn route_tasks_locked(&self, state: &InnerState, key: &AccountKey) -> Result<Vec<RouteTask>, String> {
    let mut tasks = Vec::new();
    if state.desktop_extra_webviews.iter().any(|(k,..)| k == key) {
      tasks.push(RouteTask::busy("请先关闭该账号的独立窗口"));
    }
    if let Some(reason) = Self::warm_task_reason(state, key, &HashSet::new()) {
      tasks.push(RouteTask::busy(reason));
    }
    if state.in_flight_group_members.keys().any(|k| base_account_key(k) == *key) {
      tasks.push(RouteTask::busy("群聊任务执行中"));
    }
    let mut direct = self.direct_inflight_cancels.lock().map_err(|_| "无法读取任务状态")?
      .keys().filter(|(p,id,_)| p == &key.provider_id && id == &key.uuid)
      .map(|(_,_,id)| id.clone()).collect::<HashSet<_>>();
    for chat in state.store.cue_direct_chats.iter().filter(|c|
      c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid)
    {
      for msg in &chat.messages {
        let uncertain = msg.task.as_ref().is_some_and(|t| t.submission_unconfirmed);
        let Some(reason) = task_label(msg.status, uncertain) else { continue };
        let can_stop = direct.remove(&msg.id) && !uncertain && matches!(msg.status,
          GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming);
        let mut task = RouteTask::busy(format!("轻量聊天 · {reason} · {}", msg.id));
        if can_stop { task.stop_id = Some(msg.id.clone()); }
        if uncertain && msg.status == GroupReplyStatus::Error { task.lookup_message = Some(msg.id.clone()); }
        tasks.push(task);
      }
    }
    if !direct.is_empty() || self.in_flight_protocol_muse.lock().map_err(|_| "无法读取协议状态")?
      .get(key).is_some_and(|count| *count > 0) {
      tasks.push(RouteTask::busy("本机协议请求进行中"));
    }
    for group in &state.store.group_chats {
      for msg in group.messages.iter().filter(|m| m.sender.as_ref().is_some_and(|s| base_account_key(s) == *key)) {
        let uncertain = msg.task.as_ref().is_some_and(|t| t.submission_unconfirmed);
        let Some(reason) = task_label(msg.status, uncertain) else { continue };
        let mut task = RouteTask::busy(format!("{} · {reason} · {}", group.name, msg.id));
        if uncertain && msg.status == GroupReplyStatus::Error {
          task.lookup_group = Some(group.id.clone());
          task.lookup_message = Some(msg.id.clone());
        }
        tasks.push(task);
      }
    }
    Ok(tasks)
  }

  pub(crate) async fn inspect_muse_route(self: &Arc<Self>, app: &AppHandle, uuid: String,
    stop_id: Option<String>, lookup_id: Option<String>) -> Result<Vec<RouteTask>, String> {
    let key = AccountKey { provider_id: ProviderId::muse(), uuid };
    self.refresh_muse_web_tasks(app).await;
    let tasks = {
      let locked = self.inner.lock().await;
      if !locked.store.accounts.iter().any(|a| a.provider_id == key.provider_id && a.uuid == key.uuid) {
        return Err("账号已不存在".into());
      }
      self.route_tasks_locked(&locked, &key)?
    };
    if let Some(id) = stop_id {
      if !tasks.iter().any(|t| t.stop_id.as_ref() == Some(&id)) { return Err("任务已变化，请重新确认。".into()); }
      self.cancel_direct_message(app, "muse", &key.uuid, &id).await?;
    } else if let Some(id) = lookup_id {
      let item = tasks.iter().find(|t| t.lookup_message.as_ref() == Some(&id)).ok_or("待查任务已变化")?;
      if let Some(group) = &item.lookup_group {
        Box::pin(self.sync_group_message_checked(app, group.clone(), id, Some(&key))).await?;
      } else {
        self.sync_muse_direct_task_from_remote(app, &key.provider_id, &key.uuid, &id, None).await?;
      }
    } else { return Ok(tasks); }
    let locked = self.inner.lock().await;
    self.route_tasks_locked(&locked, &key)
  }

  pub(super) async fn switch_muse_network(self: &Arc<Self>, app: &AppHandle,
    mut locked: tokio::sync::MutexGuard<'_, InnerState>, index: usize, next: AccountRecord,
  ) -> Result<ManagerSnapshot, String> {
    let previous = locked.store.accounts[index].clone();
    let key = AccountKey { provider_id: previous.provider_id.clone(), uuid: previous.uuid.clone() };
    let transition = Transition::start(&key.uuid)?;
    let mut accounts = locked.store.accounts.clone();
    accounts[index] = next.clone();
    let pools = locked.store.proxy_pools.clone();
    let relay = locked.store.settings.relay_proxy.clone();
    let active = locked.active_slot.as_ref().is_some_and(|s| s.account_key == key) && !Self::uses_native_direct_stage(&previous);
    let reopen = if active {
      let seq = self.current_seq.fetch_add(1, Ordering::SeqCst) + 1;
      self.hide_foreground_slot(app, seq, &mut locked).await;
      Some(seq)
    } else { None };
    locked.prewarm_failed.remove(&key);
    if let Some(entry) = locked.warm_pool.remove(&key) { Self::close_warm_entry(app, entry); }
    crate::proxy_bridge::invalidate_account_route(&key.uuid);
    crate::protocol_muse::invalidate_account_caches(&key.uuid);
    drop(locked);
    // Stage the sidecar first. The previous settings remain durable until
    // a credential-free connection through the proposed route succeeds.
    let result: Result<_, String> = async {
      crate::singbox_sidecar::sync_runtime(app, &pools, &relay, &accounts).await
        .map_err(|_| "代理内核未能应用新配置".to_string())?;
      let proxy = {
        let locked = self.inner.lock().await;
        Self::resolve_configured_proxy(&locked.store, &next)?
      };
      let client = crate::protocol_client::build_protocol_http_client(proxy.as_ref(), 10)?;
      let status = client.head("https://muse.ai/").send().await.map_err(|_| "无法通过新网络连接 Muse")?.status();
      if !status.is_success() && !status.is_redirection() && status.as_u16() != 405 {
        return Err(format!("Muse 连通性检查返回 HTTP {}", status.as_u16()));
      }
      let mut state = self.inner.lock().await;
      let pos = state.store.accounts.iter().position(|a| a.uuid == key.uuid && a.provider_id == key.provider_id)
        .ok_or("账号已移除")?;
      let current = &state.store.accounts[pos];
      if !same_route(&previous, current) || state.store.proxy_pools != pools || state.store.settings.relay_proxy != relay
        || current.alias != previous.alias || current.timezone != previous.timezone || current.group_name != previous.group_name {
        return Err("检查期间配置已更改，请重新打开编辑页。".into());
      }
      self.ensure_route_change_idle(&state, current)?;
      let mut applied = current.clone();
      if applied.video_quota_cooldown_kind.as_deref() == Some("region") {
        applied.video_quota_cooldown_until_ms = None;
        applied.video_quota_cooldown_kind = None;
        applied.video_quota_cooldown_reason = None;
        applied.video_quota_streak = 0;
      }
      applied.alias = next.alias;
      applied.auto_alias = next.auto_alias;
      applied.group_name = next.group_name;
      applied.timezone = next.timezone;
      applied.proxy_url = next.proxy_url;
      applied.proxy_pool_id = next.proxy_pool_id;
      applied.proxy_pool_node_id = next.proxy_pool_node_id;
      applied.proxy_via_relay = next.proxy_via_relay;
      applied.proxy_relay_url = next.proxy_relay_url;
      applied.proxy_skip_system_proxy = next.proxy_skip_system_proxy;
      applied.proxy_session_nonce = next.proxy_session_nonce;
      if applied.account_email.is_none() { applied.account_email = next.account_email; }
      let old = std::mem::replace(&mut state.store.accounts[pos], applied.clone());
      if let Err(err) = state.persist_metadata() { state.store.accounts[pos] = old; return Err(err); }
      self.mark_store_dirty();
      for pool in &pools { Self::sync_bound_pool_routes(&state.store, &pool.id); }
      Self::sync_chained_account_routes(&state.store);
      state.account_page_errors.remove(&key);
      state.notice = Some("账号网络已切换，Muse 连接检查通过。实际出口需单独检测。".into());
      Ok((applied, state.app_data_dir.clone(), Self::snapshot_from_locked(&state)))
    }.await;
    let (account, dir, snapshot) = match result {
      Ok(v) => v,
      Err(err) => {
        crate::proxy_bridge::invalidate_account_route(&key.uuid);
        if self.sync_singbox_runtime(app).await.is_err() {
          return Err(format!("{err}。原配置已保留，代理内核恢复失败。账号已暂停，请修复后重新切换。"));
        }
        transition.finish();
        self.emit_snapshot(app, &self.get_snapshot().await);
        return Err(format!("{err}。已保留原网络，请检查设置后重试，或重新打开原账号。"));
      }
    };
    transition.finish();
    self.emit_snapshot(app, &snapshot);
    if let Some(seq) = reopen.filter(|seq| self.current_seq.load(Ordering::SeqCst) == *seq) {
      let vid = self.view_counter.fetch_add(1, Ordering::SeqCst);
      return self.open_desktop_session(app, account, dir, seq, vid, false).await
        .map_err(|_| "网络已验证并保存，但网页打开失败。请重开账号或在设置中切回原网络。".to_string());
    }
    Ok(snapshot)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn switching_pauses_only_the_selected_route_until_recovered() {
    let first = Transition::start("test-switch").unwrap();
    assert!(paused("test-switch"));
    assert!(!paused("unrelated"));
    assert!(Transition::start("test-switch").is_err());
    drop(first);
    assert!(paused("test-switch"));
    Transition::start("test-switch").unwrap().finish();
    assert!(!paused("test-switch"));
  }
  #[test]
  fn old_login_prompts_do_not_block_network_repair_but_unconfirmed_tasks_do() {
    assert!(task_label(GroupReplyStatus::NeedsAuth, false).is_none());
    assert!(task_label(GroupReplyStatus::Error, true).is_some());
    assert!(task_label(GroupReplyStatus::Error, false).is_none());
    assert!(task_label(GroupReplyStatus::WaitingApproval, false).is_some());
  }
}
