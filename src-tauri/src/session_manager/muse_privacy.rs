//! Read and change a permission on the verified Windows profile only.
//! No permissions are copied to other accounts, sync bundles or third-party popups.
use super::*;
use windows::core::{BOOL, Interface, PWSTR, HSTRING};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler};

#[derive(serde::Deserialize, Debug)]
pub struct Change {
  pub origin: String,
  pub kind: String,
  pub state: String,
}

#[derive(serde::Serialize)]
pub struct SiteRule {
  origin: String,
  kind: &'static str,
  state: &'static str,
}

#[derive(serde::Serialize)]
#[serde(rename_all="camelCase")]
pub struct PrivacyReport {
  instance: u64,
  actual: &'static str,
  reputation: Option<bool>,
  current_origin: Option<String>,
  rules: Vec<SiteRule>,
}

const KINDS: [(&str, COREWEBVIEW2_PERMISSION_KIND); 5] = [
  ("camera", COREWEBVIEW2_PERMISSION_KIND_CAMERA),
  ("microphone", COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
  ("notifications", COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS),
  ("clipboard", COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ),
  ("location", COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION),
];

fn site_origin(raw: &str) -> Option<String> {
  let u = url::Url::parse(raw).ok()?;
  if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.host().is_none() { return None; }
  Some(u.origin().ascii_serialization())
}

impl PrivacyReport {
  fn check(&self, ch: &Change, prefs: &crate::storage::MusePrivacySettings, uuid: &str)
    -> Result<(COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_STATE), String> {
    if site_origin(&ch.origin).as_deref() != Some(ch.origin.as_str()) ||
      !(self.current_origin.as_ref() == Some(&ch.origin) || self.rules.iter().any(|r| r.origin == ch.origin)) {
      return Err("网站已变化，请刷新权限列表".into());
    }
    let kind = KINDS.iter().find(|(name,_)| *name == ch.kind).ok_or("不支持此权限")?.1;
    let state = match ch.state.as_str() {
      "allow" => {
        let blocked = if ch.kind == "location" { !prefs.ask_location.iter().any(|s|s==uuid) }
          else { prefs.block_capture.iter().any(|s|s==uuid) };
        if blocked { return Err("账号设置当前阻止这项权限，请先修改并保存账号设置".into()); }
        COREWEBVIEW2_PERMISSION_STATE_ALLOW
      }
      "deny" => COREWEBVIEW2_PERMISSION_STATE_DENY,
      "default" => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
      _ => return Err("无效的权限选项".into()),
    };
    Ok((kind, state))
  }
}

async fn read_profile(view: &tauri::Webview, instance: u64) -> Result<PrivacyReport, String> {
  let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
  view.with_webview(move |v| unsafe {
    let call = (|| -> windows::core::Result<()> {
      let core = v.controller().CoreWebView2()?;
      let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
      let mut actual = COREWEBVIEW2_TRACKING_PREVENTION_LEVEL::default();
      profile.cast::<ICoreWebView2Profile3>()?.PreferredTrackingPreventionLevel(&mut actual)?;
      let actual = if actual == COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT { "严格" }
        else if actual == COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED { "平衡" } else { "其他" };
      let mut enabled = BOOL::default();
      let reputation = core.Settings().and_then(|s| s.cast::<ICoreWebView2Settings8>())
        .and_then(|s|s.IsReputationCheckingRequired(&mut enabled)).ok().map(|_|enabled.as_bool());
      let mut src = PWSTR::null();
      core.Source(&mut src)?;
      let current_origin = site_origin(&take_pwstr(src));
      let cb = tx.clone();
      profile.cast::<ICoreWebView2Profile4>()?.GetNonDefaultPermissionSettings(
        &GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(move |status, items| {
          let data = (|| -> windows::core::Result<PrivacyReport> {
            status?;
            let mut rules = vec![];
            if let Some(items) = items {
              let mut count = 0;
              items.Count(&mut count)?;
              for i in 0..count {
                let item = items.GetValueAtIndex(i)?;
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                item.PermissionKind(&mut kind)?;
                let Some(&(name,_)) = KINDS.iter().find(|(_,k)| *k == kind) else { continue; };
                let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
                item.PermissionState(&mut state)?;
                let mut raw = PWSTR::null();
                item.PermissionOrigin(&mut raw)?;
                let Some(origin) = site_origin(&take_pwstr(raw)) else { continue; };
                rules.push(SiteRule {origin,kind:name, state: if state == COREWEBVIEW2_PERMISSION_STATE_ALLOW { "allow" }
                  else if state == COREWEBVIEW2_PERMISSION_STATE_DENY { "deny" } else { "default" }});
              }
            }
            Ok(PrivacyReport {instance, actual, reputation, current_origin, rules})
          })();
          let _ = cb.send(data.map_err(|e|e.to_string()));
          Ok(())
        })))
    })();
    if let Err(e) = call { let _=tx.send(Err(format!("读取网站权限失败，请检查 WebView2 版本。{e}"))); }
  }).map_err(|e|e.to_string())?;
  tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv()).await
    .map_err(|_|"读取网站权限超时")?.ok_or("网页已关闭")?
}

async fn write_profile(view: &tauri::Webview, origin: String, kind: COREWEBVIEW2_PERMISSION_KIND,
                       state: COREWEBVIEW2_PERMISSION_STATE) -> Result<(), String> {
  let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
  view.with_webview(move |v| unsafe {
    let call = (|| -> windows::core::Result<()> {
      let profile = v.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?;
      let cb=tx.clone();
      profile.cast::<ICoreWebView2Profile4>()?.SetPermissionState(
        kind, &HSTRING::from(origin), state,
        &SetPermissionStateCompletedHandler::create(Box::new(move |status| {
          let _ = cb.send(status.map_err(|e|e.to_string()));
          Ok(())
        })))
    })();
    if let Err(e) = call { let _=tx.send(Err(e.to_string())); }
  }).map_err(|e|e.to_string())?;
  tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv()).await
    .map_err(|_|"权限写入超时，请刷新确认结果")?.ok_or("网页已关闭")?
}

impl SessionManager {
  pub async fn muse_site_permissions(&self, app: &AppHandle, uuid: String, instance: u64, change: Option<Change>)
    -> Result<PrivacyReport, String> {
    let key = AccountKey { provider_id: ProviderId::muse(), uuid };
    let (label, login) = {
      let locked = self.inner.lock().await;
      let entry = locked.warm_pool.get(&key).filter(|e|e.view_instance_id == instance && e.paint_ready)
        .ok_or("请先打开该账号的网页并等待加载完成")?;
      (entry.webview_label.clone(), Self::login_version(&locked, &key))
    };
    let view = app.get_webview(&label).ok_or("该网页已释放")?;
    let mut report = read_profile(&view, instance).await?;
    if let Some(change) = change {
      let (kind,state) = {
        let locked=self.inner.lock().await;
        if !Self::is_view_instance_valid(&locked,&key,instance) || !Self::same_login(&locked,&key,&login) {
          return Err("网页或账号已变化，请重新打开设置".into());
        }
        report.check(&change, &locked.store.settings.muse_privacy, &key.uuid)?
      };
      write_profile(&view,change.origin.clone(),kind,state).await?;
      report=read_profile(&view,instance).await?;
      if report.rules.iter().find(|r|r.origin==change.origin && r.kind==change.kind)
        .map_or("default",|r|r.state) != change.state {
        return Err("当前运行时未应用这项权限，请刷新并核对网站设置".into());
      }
    }
    let locked=self.inner.lock().await;
    if !Self::is_view_instance_valid(&locked,&key,instance) || !Self::same_login(&locked,&key,&login) {
      return Err("网页或账号已变化，请刷新设置".into());
    }
    Ok(report)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn muse_origins_strip_paths_and_reject_permission_scope_changes() {
    assert_eq!(site_origin("https://TEST.invalid:8443/page?q=1").as_deref(),Some("https://test.invalid:8443"));
    assert!(site_origin("data:text/html,hello").is_none());
    assert!(site_origin("https://user@test.invalid/").is_none());
    let r=PrivacyReport {instance:1,actual:"平衡",reputation:Some(true),
      current_origin:Some("https://one.invalid".into()),rules:vec![]};
    let mut prefs=crate::storage::MusePrivacySettings::default();
    let mut c=Change {origin:"https://one.invalid".into(),kind:"location".into(),state:"allow".into()};
    assert!(r.check(&c,&prefs,"a").is_err());
    prefs.ask_location.push("a".into());
    assert!(r.check(&c,&prefs,"a").is_ok());
    assert!(r.check(&c,&prefs,"b").is_err());
    c.origin="https://two.invalid".into();
    assert!(r.check(&c,&prefs,"a").is_err());
    c.origin="https://one.invalid".into();
    prefs.block_capture.push("a".into());
    for k in ["camera","microphone","notifications","clipboard"] {
      c.kind=k.into(); c.state="allow".into();
      assert!(r.check(&c,&prefs,"a").is_err());
      assert!(r.check(&c,&prefs,"b").is_ok());
      c.state="default".into();
      assert!(r.check(&c,&prefs,"a").is_ok());
    }
  }
}
