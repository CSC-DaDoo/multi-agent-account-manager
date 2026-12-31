import type { ManagerSnapshot, MuseWarmSettings, GroupChatMessage } from "./types.ts";

export function warmDraft(source?: MuseWarmSettings): MuseWarmSettings {
  return {
    startup: source?.startup ?? false,
    hover: source?.hover ?? false,
    refill: source?.refill ?? false,
    keepOnSwitch: source?.keepOnSwitch ?? true,
    idleFloor: Math.max(0, Math.min(24, Math.trunc(source?.idleFloor || 0))),
    pinned: [...new Set(source?.pinned ?? [])],
    paused: [...new Set(source?.paused ?? [])],
  };
}

export function codexMcpToml(port: number): string {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("请先保存有效的 MCP 端口");
  return [
    "[mcp_servers.diehao-desktop]",
    'url = "http://127.0.0.1:' + port + '/mcp"',
    'bearer_token_env_var = "DIEHAO_MCP_TOKEN"',
  ].join("\n");
}

function activeTasks(state: ManagerSnapshot) {
  const byId = new Map<string, string[]>();
  const stages: Partial<Record<GroupChatMessage["status"], string>> = {
    queued: "已排队", sending: "发送中", streaming: "接收中", reconciling: "核对回执",
    waiting_approval: "等待批准", needs_auth: "等待登录",
  };
  const collect = (uuid: string, source: string, message: GroupChatMessage) => {
    const step = message.task?.submissionUnconfirmed ? "回执待确认" : stages[message.status];
    if (!step) return;
    const values = byId.get(uuid) ?? [];
    const progress = message.stageLabel?.trim().slice(0, 72);
    values.push([source, step, progress, message.id?.slice(0, 8)].filter(Boolean).join(" · "));
    byId.set(uuid, values);
  };
  for (const chat of state.cueDirectChats ?? []) {
    if (chat.providerId === "muse") for (const m of chat.messages) collect(chat.accountUuid, "单聊", m);
  }
  for (const group of state.groupChats ?? []) {
    for (const m of group.messages) {
      if (m.sender?.providerId === "muse") collect(m.sender.uuid, "群聊 " + group.name, m);
    }
  }
  return byId;
}

export function warmSummary(state: ManagerSnapshot) {
  const occupied = state.museWarmViews?.length ?? 0;
  const capacity = state.settings?.maxWarmDesktopViews ?? (state.platform === "windows" ? 4 : 10);
  const idle = (state.museWarmViews ?? []).filter(view => view.ready && !view.protected &&
    state.activeAccount?.uuid !== view.uuid && state.switchingAccount?.uuid !== view.uuid).length;
  const queued = state.museWaiters?.length ?? 0;
  return { occupied, capacity, idle, queued };
}

export function warmRows(state: ManagerSnapshot, draft: MuseWarmSettings) {
  const tasks = activeTasks(state);
  const views = new Map((state.museWarmViews ?? []).map(v => [v.uuid, v]));
  const pools = new Map((state.proxyPools ?? []).map(pool => [pool.id, pool.name]));
  const pinned = new Set(draft.pinned);
  const paused = new Set(draft.paused);
  return state.accounts.filter(a => a.providerId === "muse").map(a => {
    const view = views.get(a.uuid);
    const active = state.activeAccount?.uuid === a.uuid || state.switchingAccount?.uuid === a.uuid;
    const pin = pinned.has(a.uuid);
    const waiting = state.museWaiters?.find(([uuid]) => uuid === a.uuid)?.[1];
    const force = !!view?.canForce && !!view.instance && !pin && !active;
    const network = a.proxyPoolId ? (pools.get(a.proxyPoolId) || "代理池失效") :
      a.proxyUrl ? "指定代理" : a.proxyViaRelay ? "中转" : "系统网络";
    const label = !view ? a.lightweightChat ? (active ? "当前轻量会话" : "轻量会话") : "未驻留"
      : !view.ready ? "加载中" : active ? "前台" : view.suspended ? "已挂起" : "后台";
    const ongoing = tasks.get(a.uuid) ?? [];
    const webTask = view?.task || view?.webTask;
    if (webTask && !(ongoing.length && webTask === "聊天、授权或回执待处理")) ongoing.unshift(webTask);
    const savedPin = state.settings?.museWarm?.pinned?.includes(a.uuid) ?? false;
    const reason = !view ? waiting ? "等待可用名额" : a.lightweightChat ? "轻量会话无需常驻网页" : "未打开网页"
      : view.reason || (active ? "前台使用中" : savedPin ? "已固定" : view.protected ? "任务保护中" : "空闲，可回收");
    const canOpen = a.authState === "authenticated" && !a.lightweightChat;
    const unavailable = state.pendingCleanup?.some(k => k.providerId === "muse" && k.uuid === a.uuid);
    const disabled = !!(active || unavailable || (!view && !!waiting) || (view ?
      (view.protected && !force) || pin || !view.ready : !canOpen));
    const action = force ? "force-release:" + view?.instance : view ? "release" : "manual";
    const actionTitle = unavailable ? "目录待清理" : active ? "当前选中此账号" : !view ?
      waiting ? "已排队" : a.lightweightChat ? "轻量聊天无需预热" : !canOpen ? "登录后可预热" : "立即请求打开后台网页"
      : pin !== savedPin && pin ? "已勾选固定，保存后生效" : disabled ? reason : "只关闭本机网页，保留登录资料";
    return {
      uuid: a.uuid, alias: a.alias || a.uuid.slice(0, 8), network, label, pin,
      paused: paused.has(a.uuid), mode: a.lightweightChat ? "轻量" : "网页",
      last: view?.lastUsedMs ? new Date(view.lastUsedMs).toLocaleString() : "",
      waiting, reason, occupied: !!view, tasks: ongoing, action, disabled, actionTitle,
      pinChanged: pin !== savedPin,
      actionLabel: force ? "强制释放…" : view ? "释放网页" : waiting ? "排队中" : "手动预热",
    };
  });
}

export const museRemovalScope = "将关闭所选账号的本机网页，移除账号、本机单聊记录、群成员关联、登录资料与 Cookie。仅回收已确认无引用的缓存。保留共享素材、归属待查文件和另存成片。开启同步后，账号列表变更可能同步到其他设备。不会注销 Muse 官方账号。";

export function cleanupRows(state: ManagerSnapshot) {
  const errors = new Map((state.cleanupErrors ?? []).filter(([k]) => k.providerId === "muse")
    .map(([k, message]) => [k.uuid, message]));
  return state.pendingCleanup.filter(k => k.providerId === "muse").map(k => ({
    uuid: k.uuid,
    reason: errors.get(k.uuid) || "正在等待目录清理",
    retained: state.accounts.some(a => a.providerId === "muse" && a.uuid === k.uuid)
  }));
}
