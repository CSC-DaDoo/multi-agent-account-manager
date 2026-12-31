import type { AccountKey, AccountRecord, ProxyPool, RelayProxyConfig, SubscriptionNode } from "./types";

type Draft = {
  poolId: string | null;
  proxiesDraft: string;
  subNodes: SubscriptionNode[];
  selectedAccounts: AccountKey[];
  accountNodeDraft: Record<string, string>;
  relayEnableIpv6Draft: boolean;
};
const key = (a: AccountKey) => a.providerId + ":" + a.uuid;
export function accountLabel(a: AccountRecord) {
  return (a.alias || "未命名").replace(/[\r\n\t]/g, " ") + " · " + a.uuid.slice(0, 8);
}

export function poolIssue(acc: AccountRecord, pools: ProxyPool[]) {
  if (!acc.proxyPoolId) return "";
  const pool = pools.find(p => p.id === acc.proxyPoolId);
  if (!pool) return "代理池缺失";
  const pin = acc.proxyPoolNodeId;
  if (!pin) return pool.proxies.length || pool.subscriptionNodes?.some(n => n.enabled) ? "" : "没有可用节点";
  const active = pin.startsWith("manual:") ? pool.proxies.includes(pin.slice(7))
    : pool.subscriptionNodes?.some(n => n.id === pin && n.enabled);
  return active ? "" : "固定节点已移除或停用";
}

// Do not display manual node IDs or connection strings, which can include credentials.
export function poolReview(accounts: AccountRecord[], draft: Draft, relay?: RelayProxyConfig) {
  const selected = new Set(draft.selectedAccounts.map(key));
  const ids = new Set(draft.subNodes.filter(n => n.enabled).map(n => n.id));
  for (const p of draft.proxiesDraft.split(/\r?\n/).map(p => p.trim())) {
    if (p && !p.startsWith("#")) ids.add("manual:" + p);
  }
  const changes: string[] = [];
  const assignments = [];
  for (const a of accounts) {
    const wasBound = Boolean(draft.poolId && a.proxyPoolId === draft.poolId);
    const chosen = selected.has(key(a));
    if (!chosen && !wasBound) {
      if (a.proxyViaRelay && (Boolean(draft.poolId && relay?.poolId === draft.poolId)
        || Boolean(relay?.enableIpv6) !== draft.relayEnableIpv6Draft)) {
        changes.push(accountLabel(a) + "　中转配置受影响");
      }
      continue;
    }
    const member = {providerId: a.providerId, uuid: a.uuid};
    const prev = a.proxyPoolNodeId || null;
    // Only a deliberately selected empty option means automatic assignment.
    const next = draft.accountNodeDraft[key(a)] ?? (wasBound ? prev : null);
    const nodeId = chosen ? next?.trim() || null : null;
    const reason = !chosen ? "解绑并改用系统网络"
      : nodeId && !ids.has(nodeId) ? "原节点不可用，保留绑定并暂停"
      : !ids.size ? "无可用节点，保留绑定并暂停"
      : !wasBound ? (a.proxyPoolId ? "从其他代理池转入" : a.proxyUrl ? "替换独立代理" : "绑定此池")
      : prev && !nodeId ? "解除固定，改为自动分配"
      : nodeId && nodeId !== prev ? "改用所选固定节点"
      : nodeId ? "保留固定节点" : "继续由池分配";
    changes.push(accountLabel(a) + "　" + reason);
    assignments.push({member, nodeId, review: {
      poolId: a.proxyPoolId || null, nodeId: prev, release: !chosen,
      unpin: Boolean(prev && !nodeId && chosen),
    }});
  }
  return { changes, assignments };
}

// A subscription removed upstream cannot be guessed by name. Only restore the
// same existing ID, or the account's exact original manual entry.
export function restorePin(draft: Draft, nodeId: string) {
  if (nodeId.startsWith("manual:")) {
    const raw = nodeId.slice(7).trim();
    if (!raw || /[\r\n]/.test(raw)) return null;
    return {proxiesDraft:[draft.proxiesDraft.trim(), raw].filter(Boolean).join("\n")};
  }
  if (!draft.subNodes.some(n => n.id === nodeId)) return null;
  return {subNodes: draft.subNodes.map(n => n.id === nodeId ? {...n, enabled: true} : n)};
}

export function reviewText(lines: string[], prompt: string) {
  return "涉及 " + lines.length + " 个账号\n" + lines.join("\n") + "\n\n" + prompt;
}
