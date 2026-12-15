# 异步上下文压缩

在 Web 会话发送 `/压缩`、`/compact` 或从菜单选择压缩，默认静默提交到后台。重复提交或 Agent 忙碌时，由原生压缩指令拒绝并在会话中显示错误记录，不弹出通知条。

Web 中 `/同步压缩`、`/compact-sync` 直接等待原生压缩，公网可能超时。停用插件并刷新后恢复默认同步行为。仅接管 Web 输入框和菜单，不更改 API 的 `/compact` 或自动压缩策略。后台任务在 Host 内执行，使用当前预设的原生压缩模型，可能产生正常模型费用。

5 分钟后请求取消，不自动重试。取消可能与提交同时发生，请先检查结果。停用插件、释放 Agent 或重启 Host 可能中断任务。

## 0.4.0 开发

后台提交通过 DSH Typert v1 的 `asyncCompact/submit` 调用，不再注册辅助指令。升级 DSH 后需复测网关的会话解析和 Web 别名。

启用 `wasm-opt -Oz`。开发环境使用 wasm-pack Git 提交 `c262c3307d95c842f40221df8e2dc119b4136f7b`（包含二进制下载代理修复），不要用同版本号的 crates.io 构建覆盖。wasm-bindgen 和 wasm-opt 由 wasm-pack 管理。

发布包自带 WASM，无需安装 Rust。源码构建需要 Rust 2024、`wasm32-unknown-unknown`、`wasm-pack` 和 Node。直接运行 `wasm-pack build --target nodejs --release --out-dir pkg -- --locked`，由 wasm-pack 查找或下载原生 `wasm-opt` 并执行 `-Oz`，无需安装 npm 依赖。在 DSH 终端（已设置 `DSH_INSTALL_DIR`）运行 `npm test` 执行 Rust 测试、重新构建并验证原生命令适配。打包前先构建。

`src/machine.rs` 按调用持有任务状态，决定启动条件、命令身份和执行参数、超时取消及结果告警。`src/lib.rs` 将任务绑定为 WASM 对象 `CompactJob`。`index.js` 提供单调时钟、控制器、计时器和原生命令调用；未启动时立即释放对象，已启动时在 Promise 结束后释放。并发准入由 DSH 原生维护锁决定。`client.js` 负责 Web 命令映射与提交。
