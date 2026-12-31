(() => {
  try {
    const task = value => JSON.stringify({ task: value });
    if ((window.__maamWebReplyTracker && window.__maamWebReplyTracker.pending) ||
        Object.keys(window.__maamGroupJobs || {}).length) return task("reply");
    if (document.readyState === "loading") return task("unknown");
    const visible = element => element.getClientRects().length > 0;
    const indicators = document.querySelectorAll(
      'progress,[role="progressbar"],[role="status"],[aria-busy="true"],[data-state="uploading"],[data-state="generating"],button,[role="button"],[aria-live="polite"]'
    );
    let uncertain = false;
    for (const el of indicators) {
      if (!visible(el)) continue;
      const label = [el.getAttribute("aria-label"), el.title, el.dataset.state, (el.textContent || "").slice(0, 160)].join(" ");
      if (/上传中|正在上传|正在解析|uploading|processing file/i.test(label)) return task("upload");
      if (/停止生成|停止回答|正在生成|生成中|排队中|渲染中|stop generating|generating|rendering|in queue/i.test(label))
        return task("generate");
      // A native progress element defaults to max=1. Missing values are
      // indeterminate. aria-busy is independent of any displayed percentage.
      if (el.getAttribute("aria-busy") === "true") uncertain = true;
      if (el.matches("progress")) {
        if (el.position !== 1) uncertain = true;
      } else if (el.matches('[role="progressbar"]')) {
        const now = el.getAttribute("aria-valuenow")?.trim();
        const max = Number(el.getAttribute("aria-valuemax") ?? 100);
        const min = Number(el.getAttribute("aria-valuemin") ?? 0);
        if (!now || !Number.isFinite(max) || !Number.isFinite(min) || max <= min ||
            Number(now) !== max) uncertain = true;
      }
    }
    return task(uncertain ? "unknown" : "idle");
  } catch (_) { return JSON.stringify({task:"unknown"}); }
})()
