import test from "node:test";
import assert from "node:assert/strict";
import { SiteReports, siteGroups, trackingTitle } from "./museSite.ts";
const profile = {instance:1, actual:"平衡", currentOrigin:"https://a.invalid",rules:[
  {origin:"https://b.invalid",kind:"camera",state:"allow"},
  {origin:"https://a.invalid",kind:"location",state:"deny"},
]};
test("a website cannot inherit another site's grant; settings and live level are distinct",()=>{
  const [a,b]=siteGroups(profile);
  assert.equal(a.controls.length,5);
  assert.equal(a.controls[0].state,"default");
  assert.equal(b.controls[0].state,"allow");
  assert.equal(b.controls[4].state,"default");
  assert.match(trackingTitle(true,false,profile),/当前 平衡.*严格.*未保存/);
  assert.match(trackingTitle(true,true,profile),/待重开/);
  assert.doesNotMatch(trackingTitle(false,false,profile),/待重开/);
});
test("closing and replacing a webview during a permission lookup discards its late result",async()=>{
  let release;
  const reports=new SiteReports();
  const first=reports.load("a",1,()=>new Promise(resolve=>release=resolve));
  await reports.load("a",2,async()=>({...profile,instance:2,rules:[]}));
  release(profile); await first;
  assert.equal(reports.get("a",1),undefined);
  assert.equal(reports.get("a",2).report.rules.length,0);
  assert.equal(reports.get("b",2),undefined);
  reports.clear();
  assert.equal(reports.get("a",2),undefined);
});
