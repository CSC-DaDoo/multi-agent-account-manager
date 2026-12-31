export type PermissionChange = { origin: string; kind: string; state: string };
export type SiteReport = {
  instance: number;
  currentOrigin: string | null;
  actual: string;
  reputation: boolean | null;
  rules: PermissionChange[];
};

export const siteKinds = [
  ["camera", "相机"], ["microphone", "麦克风"], ["notifications", "通知"],
  ["clipboard", "读取剪贴板"], ["location", "定位"],
] as const;

export function siteGroups(report: SiteReport) {
  const sites = new Set([report.currentOrigin, ...report.rules.map(r => r.origin)]);
  return [...sites].filter((s): s is string => !!s).map(origin => ({
    origin, controls: siteKinds.map(([kind, label]) => ({
      kind, label, state: report.rules.find(r => r.origin === origin && r.kind === kind)?.state ?? "default",
    })),
  }));
}

export function trackingTitle(draft: boolean, saved: boolean, report?: SiteReport) {
  const choice = draft ? "严格" : "平衡";
  const live = report ? "当前 " + report.actual : "尚未读取";
  const suffix = draft !== saved ? "（未保存）" : report && report.actual !== choice ? "（待重开）" : "";
  return "网站隐私 · " + live + " · 设置 " + choice + suffix;
}

type Row = { instance: number; busy?: boolean; report?: SiteReport; error?: string };
export class SiteReports {
  private rows = new Map<string, Row>();
  open = new Set<string>();
  clear() { this.rows.clear(); this.open.clear(); }
  get(id: string, instance?: number) {
    const r = this.rows.get(id);
    return instance && r?.instance === instance ? r : undefined;
  }
  async load(id: string, instance: number, request: () => Promise<SiteReport>) {
    const previous = this.get(id, instance);
    if (previous?.busy) return;
    const row: Row = { instance, busy: true, report: previous?.report };
    this.rows.set(id, row);
    try {
      const result = await request();
      if (result.instance === instance) row.report = result;
      else throw Error("窗口已变化，请重新读取");
    } catch (err) {
      row.error = String(err);
      row.report = undefined;
    } finally {
      row.busy = false;
    }
  }
}
