import test from "node:test";
import assert from "node:assert/strict";
import { poolReview, poolIssue, restorePin } from "./musePool.ts";
const a = { providerId:"muse", uuid:"abcdef12-1", alias:"A", proxyPoolId:"one", proxyPoolNodeId:"node" };
const b = {...a, uuid:"bcdef123-2", alias:"A", proxyPoolId:"two"};
const draft = {poolId:"one", subNodes:[], proxiesDraft:"", selectedAccounts:[a], accountNodeDraft:{}, relayEnableIpv6Draft:false};
test("a vanished pin stays bound, new and disabled nodes do not replace it", () => {
  const nodes = [{id:"node", enabled:false},{id:"other", enabled:true}];
  const result = poolReview([a,b], {...draft,subNodes:nodes});
  assert.equal(result.assignments[0].nodeId, "node");
  assert.equal(result.changes.length,1);
  assert.match(result.changes[0], /abcdef12.*保留绑定并暂停/);
  const pools = [{id:"one", proxies:[], subscriptionNodes:nodes}];
  assert.match(poolIssue(a,pools),/停用/);
  nodes[0].enabled = true;
  assert.equal(poolIssue(a,pools),"");
  assert.match(poolIssue(b,pools),/代理池缺失/);
});
test("release to system and automatic assignment are distinct, with no proxy secret displayed",()=>{
  const saved = {...a,proxyPoolNodeId:"manual:https://user:secret@localhost"};
  const unbound = poolReview([saved],{...draft, selectedAccounts:[]});
  assert.equal(unbound.assignments[0].review.release,true);
  assert.match(unbound.changes[0],/系统网络/);
  assert.doesNotMatch(unbound.changes[0],/secret/);
  const freed = poolReview([saved],{...draft,proxiesDraft:"http://127.0.0.1",accountNodeDraft:{"muse:abcdef12-1":""}});
  assert.equal(freed.assignments[0].review.unpin,true);
  assert.equal(freed.assignments[0].review.release,false);
  assert.match(freed.changes[0],/解除固定/);
});
test("restore uses the original node only and rejects multiline entries",()=>{
  assert.equal(restorePin(draft,"missing"),null);
  assert.equal(restorePin(draft,"manual:first\nsecond"),null);
  assert.equal(restorePin(draft,"manual:http://localhost:1234").proxiesDraft,"http://localhost:1234");
  const nodes = [{id:"node",enabled:false},{id:"another",enabled:false}];
  assert.deepEqual(restorePin({...draft,subNodes:nodes},"node").subNodes.map(x=>x.enabled),[true,false]);
  assert.equal(nodes[0].enabled,false);
});
test("relay consumers are listed without becoming direct pool members",()=>{
  const outcome = poolReview([{...b, proxyViaRelay:true}], draft, {enabled:true,poolId:"one"});
  assert.equal(outcome.assignments.length,0);
  assert.match(outcome.changes[0],/中转/);
});
