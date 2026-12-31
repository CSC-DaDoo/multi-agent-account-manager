import type { AccountRecord } from "./types";

type Work = {
  label: string;
  stopId?: string | null;
  lookupGroup?: string | null;
  lookupMessage?: string | null;
};
type Inspect = (action: {stopId?: string; lookupId?: string}) => Promise<Work[]>;

// Keep a short-lived comparison in memory only. The draft may contain credentials.
export function guardDraft(active: () => boolean, values: () => unknown) {
  const before = JSON.stringify(values());
  return () => active() && JSON.stringify(values()) === before;
}

export function networkEdited(a: AccountRecord, draft: Partial<AccountRecord>) {
  const fields = ["proxyUrl", "proxyPoolId", "proxyPoolNodeId", "proxyRelayUrl", "timezone"] as const;
  return fields.some(k => (a[k] ?? "").trim() !== (draft[k] ?? "").trim())
    || Boolean(a.proxyViaRelay) !== Boolean(draft.proxyViaRelay)
    || Boolean(a.proxySkipSystemProxy) !== Boolean(draft.proxySkipSystemProxy);
}

// No task submission command is exposed here. A missing receipt is checked
// once and remains blocked until the original task has been accounted for.
export async function reviewRouteTasks(
  alias: string, inspect: Inspect, confirm: (message: string) => boolean | Promise<boolean>,
  wait: () => Promise<void>, current: () => boolean
): Promise<boolean> {
  const decide = async (message: string) => current() && (await confirm(message)) === true && current();
  const checked = new Set<string>();
  let tasks = await inspect({});
  while (tasks.length && current()) {
    const summary = [`「${alias}」还有以下任务`, ...tasks.map(t => "• " + t.label)].join("\n");
    const missing = tasks.find(t => t.lookupMessage);
    if (missing?.lookupMessage) {
      const id = missing.lookupMessage;
      if (checked.has(id)) throw new Error("原任务尚无确定结果。请回到该会话核对，程序不会重新提交。");
      if (!await decide(summary + "\n\n确认仅查询原任务？取消将保留现有网络。")) return false;
      checked.add(id);
      tasks = await inspect({ lookupId: id });
      continue;
    }
    if (await decide(summary + "\n\n确认等待最多 15 秒，结束后再切换。取消可查看能安全停止的本机任务。")) {
      for (let i = 0; i < 5 && tasks.length && current(); ++i) {
        await wait();
        if (!current()) return false;
        tasks = await inspect({});
        if (tasks.some(t => t.lookupMessage)) break;
      }
      continue;
    }
    const stoppable = tasks.filter(t => t.stopId);
    if (!stoppable.length) return false;
    if (!await decide(stoppable.map(t => t.label).join("\n") +
      "\n\n确认停止上列本机操作？远端任务可能仍在运行和计费。请核对原任务，程序不会重发。授权和下载不会被中止。")) return false;
    for (const t of stoppable) {
      if (!current()) return false;
      tasks = await inspect({ stopId: t.stopId! });
    }
  }
  return decide(`「${alias}」没有阻塞任务。将用新配置向 muse.ai 发送不带账号凭据的连接检查。验证失败会保留原网络，继续吗？`);
}
