import type { ManagerSnapshot, MuseWarmSettings } from "./types.ts";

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

export function warmRows(state: ManagerSnapshot, draft: MuseWarmSettings) {
  const views = new Map((state.museWarmViews ?? []).map(v => [v.uuid, v]));
  const pools = new Map((state.proxyPools ?? []).map(pool => [pool.id, pool.name]));
  const pinned = new Set(draft.pinned);
  const paused = new Set(draft.paused);
  return state.accounts.filter(a => a.providerId === "muse").map(a => {
    const view = views.get(a.uuid);
    const active = state.activeAccount?.uuid === a.uuid || state.switchingAccount?.uuid === a.uuid;
    const pin = pinned.has(a.uuid);
    const network = a.proxyPoolId ? (pools.get(a.proxyPoolId) || "代理池失效") :
      a.proxyUrl ? "指定代理" : a.proxyViaRelay ? "中转" : "系统网络";
    const label = active ? "前台" : !view ? "未驻留" : view.protected ? "受保护" :
      !view.ready ? "加载中" : view.suspended ? "已挂起" : "后台";
    return {
      uuid: a.uuid, alias: a.alias || a.uuid.slice(0, 8), network, label, pin,
      paused: paused.has(a.uuid), mode: a.lightweightChat ? "轻量" : "网页",
      last: view?.lastUsedMs ? new Date(view.lastUsedMs).toLocaleString() : "",
      action: view ? "release" : "manual",
      disabled: active || (view ? view.protected || pin || !view.ready :
        a.authState !== "authenticated" || !!a.lightweightChat)
    };
  });
}

