import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const text = path => readFileSync(new URL("../src-tauri/"+path,import.meta.url),"utf8");
const commands=["muse_site_permissions","refresh_muse_pool","retry_muse_cleanup","inspect_muse_route","preview_account_media"];
test("new Muse commands are registered and accessible from the local manager only",()=>{
  const build=text("build.rs"), lib=text("src/lib.rs"), acl=JSON.parse(text("capabilities/manager.json"));
  assert.equal(acl.local,true);
  assert.deepEqual(acl.webviews,["manager"]);
  assert.equal(acl.remote,undefined);
  const dispatch=lib.slice(lib.indexOf("tauri::generate_handler!["));
  for(const command of commands){
    assert.ok(build.includes('"'+command+'"'), command);
    assert.ok(dispatch.includes(command+","), command);
    const body=lib.split("async fn "+command+"(")[1]?.split("#[tauri::command]")[0];
    assert.match(body,/webview\.label\(\) != "manager"/,command);
    assert.ok(acl.permissions.includes("allow-"+command.replaceAll("_","-")),command);
  }
});
