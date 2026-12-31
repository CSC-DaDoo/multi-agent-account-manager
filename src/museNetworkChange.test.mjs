import test from "node:test";
import assert from "node:assert/strict";
import { networkEdited, reviewRouteTasks } from "./museNetworkChange.ts";

const pending = { label:"提交回执不明", lookupMessage:"m1" };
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
