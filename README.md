# 异步上下文压缩

在 DSH Web 中，`/压缩`、`/compact` 和菜单默认把压缩提交到后台；`/同步压缩`、`/compact-sync` 等待原生命令返回。插件只改变 Web 手动操作，不修改自动压缩、API 命令或模型配置。停用并刷新页面后恢复原行为。

后台提交通过 Typert v1 的 `asyncCompact/submit` 调用。提交成功不代表压缩完成，忙碌或重复提交仍由 DSH 原生命令判断。沿用当前预设的压缩模型，可能产生模型费用。5 分钟后请求取消，不自动重试；若未收到确认，先检查会话记录。停用插件、释放 Agent 或重启 Host 可能中断任务。

## 开发与安装

目标平台为 Linux x64 glibc。开发需要支持 edition 2024 的 Rust、rustfmt、Clippy、Node.js 和 npm；预编译发行包不需要 Rust。在工程根目录执行：

```sh
cargo xtask build   # 构建到 dist/dev/，不启动或重启 DSH
cargo xtask fmt     # 格式化 Rust 和手写 JS
cargo xtask check   # 静态检查
cargo xtask test    # Rust 测试和开发、正式包集成测试
cargo xtask preview               # 一次性空白环境
cargo xtask preview --profile web # 继承模型配置、关联 API Key 和 DeepSeek 官方账号授权
cargo xtask pack    # 独立构建 dist/release/ 下的 .tgz，不发布
```

开发包和发行包都使用 `plugin/index.js` 作为 Host 入口，`plugin/client.js` 作为 Web 入口。`plugin/` 是源码，`target/` 是编译缓存及暂存区，都不要直接安装。首次运行或依赖变化时 xtask 自动准备本地 npm 工具。

### 交互预览

在有图形桌面的机器上运行 `cargo xtask preview`。环境要求与下方浏览器测试相同，无需先 build 或启动常驻服务。每次从源码构建独立快照，使用 `/tmp/` 下的新数据根、随机回环端口和独立 Chrome，自动创建工作区及空会话。不替换 `dist/dev/`。关闭最后一个预览标签页或按 Ctrl+C 停止 Host 并丢弃临时数据。改源码后退出重跑。

仅显式指定 `--profile NAME` 时，从 `$DSH_HOME/profiles/NAME/`（默认 `~/.dsh/profiles/NAME/`）只读提取标准 Web 设置补丁中的默认模型、DeepSeek API Key 路由、pi-ai 提供商和顶层基础压缩配置。按路由引用从本地凭证库复制 API Key（内置 DeepSeek 路由默认引用 `DEEPSEEK_API_KEY`）。不导入环境变量密钥、自定义插件、历史会话或工作区，不执行源配置脚本。只支持普通 YAML 模型条目；不解析自定义预设内部的压缩覆盖。名称不存在会报错。

`--profile` 同时复用该 `DSH_HOME` 共享的 DeepSeek 官方账号授权（如有），即使没有 API Key 也会导入。不复制设备身份、其他账号或 Web 登录令牌。**结束预览请关闭窗口或按 Ctrl+C，不要点击「退出登录」**：服务端撤销授权可能让日常实例也需要重新登录。

仅对可信源码和可信 Profile 使用此参数：临时 Host 与插件可读取导入的凭证，调用真实模型可能计费。数据隔离不是系统权限沙箱，外部文件改动不会撤销。默认预览和 UI 测试均不继承配置。旧版 `--clean` 已移除，旧持久化目录不会被读取或删除。

### 长期试用（可选）

执行 `cargo xtask build`，在选定的试用实例中本地链接 `dist/dev/` 的绝对路径。修改源码后，等在途任务完成，再次构建成功后手动重启该实例，检查插件状态和 Web 命令菜单。原生库可能被进程缓存，仅停用再启用不能保证更新。

日常实例建议安装稳定发行包，不与开发实例共用构建目录。`cargo clean` 不删除 `dist/`；不要在链接使用期间执行 `git clean -fdx`。若 `dist/dev/` 仍是旧版分代包，先解除旧链接并移走旧目录，再执行首次构建。

## 测试与分发

`cargo test` 只测 Rust 业务。常规验证用 `cargo xtask check && cargo xtask test`。集成测试使用隔离包和模拟命令，需要已安装的 DSH，无需启动 Host 或调用真实模型。默认从 PATH 的 `dsh`、全局 npm 目录查找；可用 `DSH_INSTALL_DIR` 显式指定 `@deepseek-ai/dsh` 包根目录。分发使用 `cargo xtask pack` 生成的归档，不对源码目录直接执行 `npm pack`。

### 浏览器测试（单独运行）

```sh
cargo xtask test --ui           # 无头 Chrome
cargo xtask test --ui --headed  # 显示窗口并放慢操作，需要图形桌面
```

需要 PATH 中的 pnpm 和本机 Chrome/Chromium，非标准路径可设置 `CHROME_BIN` 为浏览器可执行文件的绝对路径。xtask 自动准备 Playwright 驱动，不下载浏览器。无需事先执行 build、启动 Host 或配置模型。

测试从源码组装临时开发包，启动独立 Profile、随机回环端口和干净浏览器。通过中文界面创建工作区、会话，验证两个菜单、四种中英文输入及请求参数；浏览器拦截压缩 RPC 并模拟 503，检查失败提示，不验证真实模型压缩。结束后关闭测试进程并清理临时数据。若升级 DSH 后引导页或菜单文案变化，需复核选择器。

## 代码导航

- `plugin/index.js` 注册 Typert 服务、桥接 Rust 原生模块并管理其生命周期。升级 DSH 后应复测网关的会话解析和 Web 别名。
- `src/lib.rs` 通过 napi-rs 导出 `CompactHost`，校验提交条件和命令身份，用 Tokio TaskTracker 跟踪任务；`src/runtime.rs` 处理超时、停用和错误反馈。取消后仍等原生命令收尾，以其最终结果为准。
