# 叠号 Muse 桌面开发版

Windows 自用版，基于叠号社区版 v0.10.1。保留 WebView2 网页、轻量聊天、额度、媒体下载、群聊、同步及本机 MCP。

## 下载 Windows x64 版

打开 [Releases 发布页](https://github.com/CSC-DaDoo/multi-agent-account-manager/releases)，展开对应版本的 **Assets**，下载以 `Muse-Windows-x64-` 开头的 ZIP。GitHub 自动生成的 Source code 压缩包只包含源码。

1. 等待当前任务完成，从托盘退出旧版，将新版完整解压到新文件夹。
2. 保留同目录的 DLL 与网络组件，运行 `multi-agent-account-manager.exe`。需要 Windows 和 Microsoft Edge WebView2 Runtime。
3. 预发布包未签名，可用 PowerShell 的 `Get-FileHash` 命令将文件的 SHA-256 与发布说明核对。已有 Muse 桌面版账号继续使用本机原数据目录。

## 使用前请留意

- Windows 版使用独立应用标识 `io.github.csc-dadoo.muse`，默认不会读写原版的账号目录。旧资料需通过原有备份或同步功能迁移。首次验证请使用副本，混合平台数据不完整时会阻止覆盖同步。
- 桌面账号列表仅显示 Muse。指定代理失效时，请先恢复节点或重新选择网络。共享配置提示与手动出口检测分开显示。
- 在设置的“智能与保活”中管理预热、固定、释放、后台检查及网站隐私。跟踪防护默认为平衡，定位默认拒绝。调整后保存并重新打开对应网页。独立目录不会改变设备硬件信息。
- 在“MCP 扩展”启用本地服务，保存后可复制 Codex 用的 TOML。令牌由运行 Codex 的环境变量 `DIEHAO_MCP_TOKEN` 提供。保留原 JSON 复制入口。请勿把密钥、登录资料或带授权的媒体链接提交到仓库。
- 指定账号的 MCP 任务不会自动转交其他账号。任务记录沿用原版内存存储，长任务完成前请保持应用运行。收到任务编号后可查询原任务，提交结果未确认时请勿再次发送。
- 预热池会列出任务、保留原因和排队状态。满池时自动打开最多等待 30 秒，手动及群聊等请求最多等待 120 秒。网页任务识别依赖页面提供的状态，强制释放可能中断本机操作。
- 资料目录清理失败时可在预热池面板查看原因并重试。共享素材仍有引用时保留，归属不明的旧文件也保留，缓存可能超过容量目标。
- 等待当前任务结束后再切换网络。账号切换线路时会向 Muse 主页做不带账号凭据的连通性检查。手动出口检测单独发起 HTTP 请求，实际结果只代表该次检测。
- 在已打开的账号网页对应的“网站隐私”中管理站点授权。站点权限立即写入该 WebView2 资料，跟踪防护保存后需重开网页。外部浏览器授权使用系统浏览器自己的资料。
- 桌面版使用手动更新。跨端同步和第三方登录须在测试环境验证。Windows 预发布版为免安装压缩包。

## 开发检查

使用 Node.js 22.18 或更新版本、Rust 和 Windows 桌面构建工具。运行 Tauri 前请安装 WebView2。使用依赖 sing-box 的订阅或中转时需准备相应组件。

```sh
npm ci
npm run build
node --test src/muse*.test.mjs
cargo check --locked --manifest-path src-tauri/Cargo.toml --tests
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
```
