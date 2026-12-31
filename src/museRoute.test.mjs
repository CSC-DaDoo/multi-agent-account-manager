import test from "node:test";
import assert from "node:assert/strict";
import { MuseRouteChecks, PoolChecks, accountConnection, exitProbeNotice } from "./museRoute.ts";

const state = () => ({
  accounts: ["a","b"].map(uuid => ({ uuid, providerId:"muse", proxyPoolId:uuid, proxyPoolNodeId:"node" })),
  proxyPools: ["a","b"].map(id => ({ id, proxies:["first"] })), settings:{},
});
test("switching A's pool invalidates only A, and late success cannot replace a newer check", () => {
  const s=state(), checks=new MuseRouteChecks();
  const old=checks.begin(s,"muse::a"), b=checks.begin(s,"muse::b");
  assert.equal(checks.begin(s,"muse::a"), undefined);
  s.proxyPools[0].proxies[0]="second";
  checks.reconcile(s);
  assert.ok(checks.get("muse::a").stale);
  assert.ok(b(s,{report:{ip:"B"}}));
  const next=checks.begin(s,"muse::a");
  assert.ok(next(s,{report:{ip:"new"}}));
  assert.equal(old(s,{report:{ip:"old"}}),false);
  assert.equal(checks.get("muse::a").report.ip,"new");
  assert.equal(checks.get("muse::b").report.ip,"B");
});
test("route checks reject late errors after session change, change back and deletion", () => {
  const s=state(), checks=new MuseRouteChecks();
  const old=checks.begin(s,"muse::a");
  s.accounts[0].proxySessionNonce="different";
  checks.reconcile(s);
  delete s.accounts[0].proxySessionNonce;
  const next=checks.begin(s,"muse::a");
  assert.equal(old(s,{error:"late"}),false);
  s.accounts.shift();
  assert.equal(next(s,{report:{ip:"orphan"}}),false);
  assert.equal(checks.get("muse::a"),undefined);
});
test("only accounts using the changed relay lose their result", () => {
  const s=state(), checks=new MuseRouteChecks();
  s.accounts[0].proxyViaRelay=true;
  s.settings.relayProxy={enabled:true,manualUrl:"route-1"};
  const a=checks.begin(s,"muse::a"),b=checks.begin(s,"muse::b");
  s.settings.relayProxy.manualUrl="route-2";
  assert.equal(a(s,{error:"old"}),false);
  assert.ok(b(s,{report:{ip:"B"}}));
});
test("node results are scoped to a pool and rejected after subscription refresh", () => {
  const s=state(), pool=new PoolChecks();
  const first=pool.begin(s,"a","node");
  const second=pool.begin(s,"b","node");
  s.proxyPools[0].subscriptionUpdatedAtMs=100;
  first(s,{report:{ip:"obsolete"}});
  second(s,{report:{ip:"B"},checkedAt:123});
  assert.deepEqual(pool.get("a","node"),{stale:true});
  assert.equal(pool.get("b","node").report.ip,"B");
  assert.equal(pool.get("b","node").checkedAt,123);
});
test("diagnostic notice identifies services and route, never proxy credentials", () => {
  const a={ proxyUrl:"http://hidden:secret@private.invalid", proxyViaRelay:true };
  const msg=exitProbeNotice(accountConnection(a));
  assert.match(msg,/中转/);
  assert.match(msg,/ipinfo\.io/);
  assert.match(msg,/HTTP/);
  assert.doesNotMatch(msg,/secret|private\.invalid|hidden/);
  assert.equal(accountConnection({}),"系统网络");
});
