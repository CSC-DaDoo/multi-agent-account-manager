// Run with Node 22.18+ from the repository root: node --test src/museDesktop.test.mjs
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { warmDraft, warmRows, codexMcpToml, cleanupRows, warmSummary } from "./museDesktop.ts";

test("prewarming is opt-in and draft edits never mutate the live settings", () => {
  assert.deepEqual(warmDraft(), { startup: false, hover: false, refill: false, keepOnSwitch: true,
    idleFloor: 0, paused: [], pinned: [] });
  const original = { hover: true, idleFloor: 100, pinned: ["a", "a"], paused: ["b"] };
  const draft = warmDraft(original);
  assert.equal(draft.idleFloor, 24);
  assert.deepEqual(draft.pinned, ["a"]);
  draft.paused.push("a");
  assert.deepEqual(original.paused, ["b"]);
});

test("only idle Muse views can be released, an authenticated cold web view can be warmed", () => {
  const a = { providerId: "muse", alias: "same", authState: "authenticated", proxyUrl: "http://private" };
  const state = {
    accounts: ["front", "pinned", "busy", "idle", "cold", "lite"].map(uuid =>
      ({ ...a, uuid, lightweightChat: uuid === "lite" })).concat([{ ...a, uuid: "external", providerId: "other" }]),
    activeAccount: { uuid: "front" },
    museWarmViews: ["front", "pinned", "busy", "idle"].map(uuid =>
      ({ uuid, ready: true, protected: uuid === "busy", lastUsedMs: 0 })),
  };
  const rows = warmRows(state, warmDraft({ pinned: ["pinned"], paused: ["lite"] }));
  assert.deepEqual(rows.filter(x => !x.disabled).map(x => [x.uuid, x.action]),
    [["idle", "release"], ["cold", "manual"]]);
  assert.equal(rows.length, 6);
  assert.equal(rows.at(-1).paused, true);
  assert.ok(!JSON.stringify(rows).includes("http://private"));
});

test("Codex config points to loopback and never contains a literal token", () => {
  const text = codexMcpToml(19732);
  assert.match(text, /http:\/\/127\.0\.0\.1:19732\/mcp/);
  assert.match(text, /bearer_token_env_var = "DIEHAO_MCP_TOKEN"/);
  assert.doesNotMatch(text, /Authorization|Bearer /);
  for (const port of [23, 99999, 1234.5, NaN, "1234"]) assert.throws(() => codexMcpToml(port));
});

test("web-only override is bound to one background view and waiters cannot double-submit", () => {
  const state = {
    accounts: ["a", "b", "c"].map(uuid => ({ uuid, providerId: "muse", authState: "authenticated" })),
    museWarmViews: ["a", "c"].map(uuid => ({
      uuid, canForce: true, instance: 17, ready: true, protected: true, webTask: "网页生成中"
    })),
    museWaiters: [["b", "预热池已满"]],
    activeAccount: { uuid: "c" }
  };
  const [a, b, c] = warmRows(state, warmDraft());
  assert.equal(a.action, "force-release:17");
  assert.equal(a.disabled, false);
  assert.equal(b.waiting, "预热池已满");
  assert.equal(b.disabled, true);
  assert.equal(c.disabled, true);
  assert.equal(c.action, "release");
  assert.equal(warmRows(state, warmDraft({pinned:["a"]}))[0].disabled, true);
});

test("web task probe protects uploads, pending replies, generation and unknown states", () => {
  const code = readFileSync(new URL("../src-tauri/src/session_manager/muse_web_task.js", import.meta.url), "utf8");
  const probe = (label, tracker, readyState = "complete") => {
    const indicator = {
      dataset: {}, title: "", textContent: label, getClientRects: () => [1],
      matches: () => false, getAttribute: () => ""
    };
    const document = { readyState, querySelectorAll: () => [indicator] };
    return JSON.parse(runInNewContext(code, { document, window: { __maamWebReplyTracker: tracker } })).task;
  };
  assert.equal(probe("正在上传文件"), "upload");
  assert.equal(probe("Stop generating"), "generate");
  assert.equal(probe("已发送", {pending:true}), "reply");
  assert.equal(probe("发送", null, "loading"), "unknown");
  assert.equal(probe("发送"), "idle");
  assert.equal(JSON.parse(runInNewContext(code, {window:{}})).task, "unknown");
});

test("finished progress does not block switching but ambiguous and busy indicators stay protected", () => {
  const code = readFileSync(new URL("../src-tauri/src/session_manager/muse_web_task.js", import.meta.url), "utf8");
  const probe = (...indicators) => JSON.parse(runInNewContext(code, {
    window: {}, document: { readyState: "complete", querySelectorAll: () => indicators }
  })).task;
  const bar = (attrs, position, textContent = "") => ({
    dataset: {}, position, textContent, getClientRects: () => [1],
    matches: sel => sel === (position === undefined ? '[role="progressbar"]' : "progress"),
    getAttribute: name => attrs[name] ?? null
  });
  assert.equal(probe(bar({}, 1)), "idle");
  for (const pos of [-1, 0, 0.99]) assert.equal(probe(bar({}, pos)), "unknown");
  assert.equal(probe(bar({"aria-valuenow":"100"})), "idle");
  assert.equal(probe(bar({"aria-valuenow":"1.0", "aria-valuemax":"1"})), "idle");
  for (const attrs of [{}, {"aria-valuenow":"100","aria-valuemax":"200"},
    {"aria-valuenow":"100","aria-busy":"true"}, {"aria-valuenow":"0","aria-valuemax":"0"}])
    assert.equal(probe(bar(attrs)), "unknown");
  assert.equal(probe(bar({}, 0.5), bar({}, 1, "正在生成")), "generate");
  assert.equal(probe(bar({}, 1, "正在上传")), "upload");
});

test("cleanup results separate removed accounts from retained session resets and unaffected providers", () => {
  const a = {providerId:"muse", uuid:"a"}, b = {...a, uuid:"b"}, other = {...a, providerId:"other"};
  assert.deepEqual(cleanupRows({
    pendingCleanup: [a, b, other], accounts: [b],
    cleanupErrors: [[a,"locked"], [other,"unrelated"]]
  }), [{ uuid:"a", reason:"locked", retained:false }, { uuid:"b", reason:"正在等待目录清理", retained:true }]);
});

test("pool capacity and retention are separate from task details and a lightweight selection", () => {
  const keys = ["lite", "back", "cold", "pin", "suspended", "waiting", "login"];
  const state = {
    settings: { maxWarmDesktopViews: 6, idleReclaimMins: 0, museWarm: { pinned: ["pin"] } },
    accounts: keys.map(uuid => ({ providerId:"muse", uuid, alias:"same",
      authState: uuid === "login" ? "logged_out" : "authenticated", lightweightChat: uuid === "lite" })),
    activeAccount: { uuid:"lite" },
    museWarmViews: [
      {uuid:"pin",ready:true,protected:true,reason:"已固定",task:"网页生成中"},
      {uuid:"back",ready:true,protected:false},
      {uuid:"suspended",ready:true,protected:false,suspended:true}
    ],
    groupChats:[{name:"视频组",messages:[{
      sender:{providerId:"muse",uuid:"pin"}, status:"streaming", id:"task-56789", stageLabel:"生成进度 50%"
    }]}],
    cueDirectChats:[{providerId:"muse",accountUuid:"lite",messages:[{
      id:"id-12345",status:"error",task:{submissionUnconfirmed:true}
    }]}],
    museWaiters:[["waiting","同代理页面仍在使用"]]
  };
  const prefs = warmDraft(state.settings.museWarm);
  const [lite,back,cold,pin,suspended,waiting,login] = warmRows(state,prefs);
  assert.deepEqual(warmSummary(state), { occupied:3, capacity:6, idle:2, queued:1 });
  assert.equal(lite.occupied,false);
  assert.equal(lite.label,"当前轻量会话");
  assert.match(lite.tasks[0],/回执待确认/);
  assert.equal(pin.reason,"已固定");
  assert.deepEqual(pin.tasks, ["网页生成中","群聊 视频组 · 接收中 · 生成进度 50% · task-567"]);
  assert.equal(back.label,"后台");
  assert.equal(suspended.label,"已挂起");
  assert.equal(cold.label,"未驻留");
  assert.equal(waiting.actionLabel,"排队中");
  assert.equal(login.disabled,true);
  state.activeAccount.uuid="back";
  assert.equal(warmRows(state,prefs)[1].label,"前台");
  assert.equal(warmSummary(state).idle,1);
});

test("manual prewarm to loading to ready to released works with all automatic triggers disabled", () => {
  const state = {
    accounts:[{uuid:"demo",providerId:"muse",authState:"authenticated"}],
    museWarmViews:[]
  };
  const prefs = warmDraft();
  const current = () => warmRows(state,prefs)[0];
  assert.equal(current().action,"manual");
  assert.equal(current().disabled,false);
  state.museWarmViews.push({uuid:"demo",ready:false,protected:true});
  assert.equal(current().disabled,true);
  state.museWarmViews[0] = {uuid:"demo",ready:true,protected:false};
  assert.equal(current().action,"release");
  assert.equal(current().disabled,false);
  state.museWarmViews = [];
  assert.equal(current().action,"manual");
  assert.equal(current().occupied,false);
});
