// Run with Node 22.18+ from the repository root: node --test src/museDesktop.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { warmDraft, warmRows, codexMcpToml } from "./museDesktop.ts";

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

