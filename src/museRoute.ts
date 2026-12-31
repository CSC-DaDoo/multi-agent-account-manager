import type { AccountRecord, IpPurityReport, ManagerSnapshot } from "./types";

type Outcome = { report?: IpPurityReport; error?: string; checkedAt?: number; connection?: string };
type Entry = Outcome & { loading?: boolean; stale?: boolean };

export function accountConnection(a: AccountRecord) {
  if (a.proxyPoolId) return a.proxyPoolNodeId ? "代理池固定节点" : "代理池当前候选节点";
  if (a.proxyViaRelay) return "指定代理和前置中转";
  if (a.proxyUrl) return "指定代理";
  return "系统网络";
}

export const exitProbeNotice = (route: string) =>
  "将通过" + route + "发起独立的 HTTP 检测请求，连接目标站点及 ipinfo.io、GeoJS、ipwho.is、ipify、Cloudflare、ipquery.io、ip-api.com 等服务。检测服务可见出口 IP，其中 ip-api.com 使用 HTTP。"
  + "\n\n结果仅代表本次检测，不能证明网页、轻量聊天或下次请求使用相同出口。继续检测吗？";

export class PoolChecks {
  private entries = new Map<string, {poolId: string; route: string; value: Entry}>();
  get(poolId: string, node: string) { return this.entries.get(JSON.stringify([poolId,node]))?.value; }
  reconcile(state: ManagerSnapshot) {
    if (!this.entries.size) return;
    for (const [k, saved] of this.entries) {
      const pool = state.proxyPools?.find(p => p.id === saved.poolId);
      if (!pool) this.entries.delete(k);
      else if (JSON.stringify(pool) !== saved.route)
        this.entries.set(k, {poolId: pool.id, route: JSON.stringify(pool), value:{stale:true}});
    }
  }
  begin(state: ManagerSnapshot, poolId: string, node: string) {
    this.reconcile(state);
    const pool = state.proxyPools?.find(p => p.id === poolId);
    if (!pool || this.get(poolId,node)?.loading) return;
    const key = JSON.stringify([poolId,node]);
    const item = {poolId, route:JSON.stringify(pool),value:{loading:true} as Entry};
    this.entries.set(key,item);
    return (latest: ManagerSnapshot | null, result: Outcome) => {
      if (!latest) { if (this.entries.get(key)===item) this.entries.delete(key); return; }
      this.reconcile(latest);
      if (this.entries.get(key) === item) this.entries.set(key,{...item, value:result});
    };
  }
}

// Compare only the account's own routing inputs. Never persist or show these values.
export function routeOf(state: ManagerSnapshot, a: AccountRecord) {
  const relay = a.proxyViaRelay ? state.settings.relayProxy : undefined;
  const pool = (id?: string | null) => id ? state.proxyPools?.find(p => p.id === id) : undefined;
  return JSON.stringify([a.proxyUrl, a.proxyPoolId, a.proxyPoolNodeId, a.proxyViaRelay,
    a.proxyRelayUrl, a.proxySkipSystemProxy, a.proxySessionNonce, pool(a.proxyPoolId), relay, pool(relay?.poolId)]);
}

export class MuseRouteChecks {
  private entries = new Map<string, { route: string; value: Entry }>();
  get(key: string) { return this.entries.get(key)?.value; }

  reconcile(state: ManagerSnapshot) {
    if (!this.entries.size) return;
    const accounts = new Map(state.accounts.map(a => [a.providerId + "::" + a.uuid, a]));
    for (const [key, saved] of this.entries) {
      const account = accounts.get(key);
      if (!account) { this.entries.delete(key); continue; }
      const route = routeOf(state, account);
      if (saved.route !== route) this.entries.set(key, { route, value: { stale: true } });
    }
  }

  begin(state: ManagerSnapshot, key: string) {
    this.reconcile(state);
    const account = state.accounts.find(a => a.providerId + "::" + a.uuid === key);
    if (!account || this.get(key)?.loading) return;
    const ticket = { route: routeOf(state, account), value: { loading: true } as Entry };
    this.entries.set(key, ticket);
    return (latest: ManagerSnapshot | null, result: Outcome) => {
      if (!latest) { if (this.entries.get(key) === ticket) this.entries.delete(key); return false; }
      this.reconcile(latest);
      // Identity also rejects A → B → A and a second check finishing before the first.
      if (this.entries.get(key) !== ticket) return false;
      this.entries.set(key, { route: ticket.route, value: result });
      return true;
    };
  }
}
