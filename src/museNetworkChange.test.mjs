import test from "node:test";
import assert from "node:assert/strict";
import { guardDraft, networkEdited, reviewRouteTasks } from "./museNetworkChange.ts";

test("confirmation is bound to both the open editor and its nested draft values", async () => {
  const draft = { selected: [{ id: "A", node: "one" }] };
  let editor = draft;
  const current = guardDraft(() => editor === draft, () => editor.selected);
  assert.equal(current(), true);
  editor = structuredClone(draft);
  assert.equal(current(), false);
  editor = draft;
  let stops = 0;
  const ok = await reviewRouteTasks("A", async ({ stopId }) => {
    if (stopId) stops++;
    return [{ label: "发送中", stopId: "t" }];
  }, async () => { draft.selected[0].node = "two"; return true; },
  async () => assert.fail("stale draft must not start waiting"), current);
  assert.equal(ok, false);
  assert.equal(stops, 0);
});

const pending = { label:"提交回执不明", lookupMessage:"m1" };
test("a declined asynchronous dialog cannot approve a lookup, a stop, or a switch", async () => {
  for (const tasks of [[pending],[{label:"发送中",stopId:"test"}],[]]) {
    const calls = [];
    const result = await reviewRouteTasks("A",async args => { calls.push(args); return tasks; },
      async () => false, async () => assert.fail("must not enter wait loop"), () => true);
    assert.equal(result,false);
    assert.deepEqual(calls,[{}]);
  }
});
test("a dialog cannot authorize a replaced draft", async () => {
  let current = true;
  assert.equal(await reviewRouteTasks("A", async () => [],
    async () => { current = false; return true; }, async () => {}, () => current),false);
});
test("a missing receipt only allows a single lookup, never a resubmission", async () => {
  const calls = [];
  await assert.rejects(reviewRouteTasks("A",async opt => { calls.push(opt); return [pending]; },
    () => true, async () => {}, () => true), /尚无确定结果/);
  assert.deepEqual(calls,[{}, {lookupId:"m1"}]);
});
test("waiting rechecks protected downloads before continuing", async () => {
  let n = 0;
  assert.equal(await reviewRouteTasks("A", async () => n++ ? [] : [{label:"下载中"}],
    () => true, async () => {}, () => true), true);
  assert.equal(n,2);
});
test("stop requires two decisions and never targets an authorization window", async () => {
  let choices = [false,true,false], calls = [];
  const auth = {label:"待授权"};
  assert.equal(await reviewRouteTasks("A",async opt => {
    calls.push(opt);
    return opt.stopId ? [auth] : [auth,{label:"生成",stopId:"m1"}];
  }, () => choices.shift(), async () => {}, () => true), false);
  assert.deepEqual(calls,[{}, {stopId:"m1"}]);
  assert.equal(networkEdited({proxyPoolId:"x"}, {proxyPoolId:"x"}),false);
  assert.equal(networkEdited({proxyPoolId:"x"}, {proxyPoolId:"y"}),true);
});
