# 叠号 Muse 桌面开发版

Windows 自用版，基于叠号社区版 v0.10.1。保留 WebView2 网页、轻量聊天、额度、媒体下载、群聊、同步及本机 MCP。

## 使用前请留意

- Windows 版使用独立应用标识 `io.github.csc-dadoo.muse`，默认不会读写原版的账号目录。旧资料需通过原有备份或同步功能迁移。首次验证请使用副本，混合平台数据不完整时会阻止覆盖同步。
- 桌面账号列表仅显示 Muse。指定代理失效时，请先恢复节点或重新选择网络。共享配置提示与手动出口检测分开显示。
- 在设置的“智能与保活”中管理预热、固定、释放、后台检查及网站隐私。跟踪防护默认为平衡，定位默认拒绝。调整后保存并重新打开对应网页。独立目录不会改变设备硬件信息。
- 在“MCP 扩展”启用本地服务，保存后可复制 Codex 用的 TOML。令牌由运行 Codex 的环境变量 `DIEHAO_MCP_TOKEN` 提供。保留原 JSON 复制入口。请勿把密钥、登录资料或带授权的媒体链接提交到仓库。
- 指定账号的 MCP 任务不会自动转交其他账号。任务记录沿用原版内存存储，长任务完成前请保持应用运行。预热池满且没有空闲网页时需要稍后重试。
- 桌面版使用手动更新。跨端同步和第三方登录须在测试环境验证。未发布独立安装包。

## 开发检查

使用 Node.js 22.18 或更新版本、Rust 和 Windows 桌面构建工具。运行 Tauri 前请安装 WebView2。使用依赖 sing-box 的订阅或中转时需准备相应组件。

```sh
npm ci
npm run build
node --test src/museDesktop.test.mjs
cargo check --locked --manifest-path src-tauri/Cargo.toml --tests
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
```
