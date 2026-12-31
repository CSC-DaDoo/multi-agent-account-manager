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
    for (const el of indicators) {
      if (!visible(el)) continue;
      const label = [el.getAttribute("aria-label"), el.title, el.dataset.state, (el.textContent || "").slice(0, 160)].join(" ");
      if (/上传中|正在上传|正在解析|uploading|processing file/i.test(label)) return task("upload");
      if (/停止生成|停止回答|正在生成|生成中|排队中|渲染中|stop generating|generating|rendering|in queue/i.test(label))
        return task("generate");
      if (el.matches('progress,[role="progressbar"],[aria-busy="true"]') &&
          el.getAttribute("aria-valuenow") !== "100") return task("unknown");
    }
    return task("idle");
  } catch (_) { return JSON.stringify({task:"unknown"}); }
})()
