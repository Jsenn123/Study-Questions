# Study Questions 开发者文档

本文件面向维护者与从源码构建的用户。只安装和使用应用请读 [用户指南](README.md)。

## 技术主线与仓库布局

TypeScript 前端由 Vite 构建，桌面壳、原生文件读写和窗口生命周期由 Rust / Tauri 2 提供。题库、草稿、掌握档案和学习记录都保存在本机，不需要后端服务。旧 Electron 工作树已退役；当前只有这一套源码主线。

工程位于仓库根目录，**命令、依赖和配置文件均以根目录为基准**，不再有外层 `tauri/` 目录。Tauri 配置中的相对路径以配置文件所在位置解析：`src-tauri/tauri.conf.json` 的 `frontendDist` 仍为 `../dist`，指向根目录的构建产物。

```text
Study-Questions/
├── README.md                  项目描述文档
├── DEVELOPMENT.md             本文件
├── CHANGELOG.md               更新日志
├── package.json               npm 脚本与依赖（唯一前端包入口）
├── package-lock.json          锁定的 npm 依赖
├── index.html                 Vite / Tauri 页面入口
├── vite.config.ts             开发服务器、Vite 构建与 Vitest 配置
├── tsconfig.json              TypeScript 配置
├── build-windows.ps1          app / NSIS / MSI 构建与发布
├── build-windows.cmd          PowerShell 便捷入口
├── scripts/seed-webview2-wix.py  MSI 离线 WebView2 载荷铺设助手
├── src/                       TypeScript 领域、状态与界面
├── public/                    favicon 与离线 highlight.js 资源
├── tests/                     Vitest 单元与回归测试
├── e2e/                       Chromium 冒烟、交互回归与性能夹具
├── src-tauri/                 Rust 桌面壳、权限、图标与打包配置
├── md/                        规范、示例与用户题库
├── release/                   本地发布物与校验值（构建生成）
├── docs/                      方案、实施计划与验收记录
├── dist/                      Vite 构建产物（生成）
├── node_modules/              npm 依赖（生成）
└── .toolchains/               可选的本地工具链与构建缓存
```

`dist/`、`node_modules/`、`src-tauri/target/`、`src-tauri/gen/schemas/`、`release/`、`docs/` 和 `.toolchains/` 属于生成物或本地记录，已在 [`.gitignore`](.gitignore) 中排除。不要将这些目录当成源码入口或提交到版本变更。

## 开发环境与常用命令

需要 Node.js ≥ 20 与 npm；桌面开发还需要 Rust ≥ 1.77.2、MSVC 工具链及 Windows 构建工具。运行桌面应用使用系统 WebView2。浏览器回归另需 Python 3、Python 版 `playwright` 和本机 Chrome 或 Edge，也可通过 `STUDY_E2E_BROWSER` 指定浏览器可执行文件。

以下命令均在仓库根目录运行：

```powershell
npm ci                              # 按 package-lock.json 安装依赖
npm run tauri dev                   # 启动 Vite 开发服务器与 Tauri 桌面窗口
npm run typecheck                   # TypeScript 严格类型检查
npm test                            # Vitest，运行 tests/
npm run build                       # 类型检查后由 Vite 生成 dist/
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build                 # 生成桌面发行包；正式发布前做桌面冒烟
```

只调试浏览器界面时可运行 `npm run dev`；它不启动 Rust 桌面壳。生产构建和浏览器回归统一使用 `npm run build` 生成的根目录 `dist/`。

规范正文只有 [`md/FORMAT.md`](md/FORMAT.md) 一份源文件：`src/standard-format.ts` 通过 `../md/FORMAT.md?raw` 在构建时嵌入，它同时驱动规范下载、预览和 AI 转换提示词。示例和题库测试也从 `../md/` 读取，不需要复制到 `src/`。开发服务器根目录现在包含这些文件，因此 `vite.config.ts` 不再把父目录加入 `server.fs.allow`。

## 源码地图

| 路径 | 职责 |
| --- | --- |
| `src/main.ts` | 应用启动入口，挂载界面并处理浏览器/Tauri 环境适配 |
| `src/app.ts` | 视图状态机、事件委托、保存调度、导入导出与响应式界面 |
| `src/bank.ts` | 围栏感知的 Markdown 解析、行号诊断、往返序列化、判分与乱序空位匹配 |
| `src/standard-format.ts` | 唯一规范原文读取、AI 转换提示词生成、外层围栏清理与诊断整理 |
| `src/import-workspace.ts` | 资料导入任务状态、候选编辑、校对历史与独立草稿存储 |
| `src/import/` | 文档解析适配、DOCX 文本抽取、候选识别与规范化规则 |
| `src/question-types.ts` | 十三种题型的唯一能力注册表：展示、输入、判分、别名与顺序 |
| `src/subjective.ts` | 主观题材料、小问、评分要点、自评与结构校验 |
| `src/vault.ts` | 稳定 ID / 内容指纹、草稿、交卷快照、复习档案、导入合并和版本操作 |
| `src/vault-store.ts` | v1 快照编解码、SHA-256、结构检查、损坏降级、旧数据迁移与保存适配 |
| `src/review.ts` | 客观结果与自评结果对应的掌握档案、错误原因、本地日期调度 |
| `src/editor.ts` | 代码作答设置、选区文本编辑、缩进、括号配对与有界撤销栈 |
| `src/markdown.ts` | HTML 转义、Markdown 渲染、代码围栏与离线 highlight.js 适配 |
| `src/question-views.ts` | 题型卡片、选项状态、反馈、参考解答和评分要点渲染 |
| `src/study-navigator.ts` | 左侧答题卡的真实结果状态与无障碍标签 |
| `src/desktop.ts` | Tauri 窗口、原生对话框、文件命令及浏览器回退 |
| `src/about.ts` | 「关于」弹层的简介、功能概览、版本与仓库地址 |
| `src/storage.ts` | 旧版题库与错题数据的兼容读取 |
| `src/types.ts` | 题库、作答、完成快照等共享类型 |
| `src/style.css` | 设计变量、亮暗主题、响应式布局与动效降级 |
| `public/lib/highlightjs/` | 随应用分发的 highlight.js 核心与语言语法包 |
| `tests/` | Vitest 领域、存储、规范解析、视图、编辑器与原生关闭握手回归 |
| `e2e/run.py` | 真实 Chromium 上的导入→答题→交卷、持久化、键盘、暂停和答题卡回归 |
| `e2e/benchmark.py` | 独立 720 题夹具的加载时间、DOM、局部刷新、分页与高亮测量 |
| `src-tauri/src/lib.rs` | 无边框窗口、窗口位置恢复、文本校验、限长快照、原子轮换与故障注入测试 |
| `src-tauri/tauri.conf.json` | 窗口、构建命令、图标与 Windows 打包配置 |
| `src-tauri/capabilities/` | 最小化的桌面窗口与对话框权限 |

## 数据与恢复口径

- `#app` 通过 `data-action` 委托事件。题库正文按数据处理，渲染前转义；不要把题面、选项或导入文件直接当 HTML 注入。
- 浏览器预览使用 `studyQuestions.vault.v1` 的 localStorage 快照；桌面端使用应用数据目录中的 `vault/vault.json`，上一版为 `vault.json.bak`。两者都保存带校验的 v1 envelope。
- 主快照与上一版都损坏或不可读时，存储进入写入锁定，窗口关闭流程也不会覆盖原始文件。恢复路径是用户选择经校验的完整备份；单一题库的版本历史只是应用内快照，不替代离盘完整备份。
- `CompletionRecord` 是完成时冻结的记录，不是当前题库的缓存。交卷后继续修改题库不会改写历史；结果页的回顾也以冻结作答为依据。
- 题目身份由稳定 UID 与版本化内容指纹支撑，当前指纹为 `v1:fnv64(题型 + 规范题干 + 规范选项)`。修改答案或解析不会改变题意身份；显式题号和已知元数据应在导入再导出后保留。
- 原生保存由 Rust 写限长临时快照，再轮换主文件与上一版；前端负责快照编码、校验和与状态调度。改动任一侧的格式、关闭握手或保存错误处理，都要同时检查另一端契约和回归测试。
- 新增题型从 `src/question-types.ts` 取能力，不在判分、展示、统计中各自复制名单。编程题与六类主观题使用显式自评，不计入自动客观正确率。

## 测试与验收

### 可重复检查

```powershell
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run build
python e2e/run.py
python e2e/benchmark.py
python e2e/benchmark.py --output report.json   # 可选：保存实测原始报告
```

`e2e/run.py` 覆盖 `smoke`、`keyboard`、`regressions`、`training_mode` 和 `navigator_and_about`，使用自己启动的临时 HTTP 服务、内存夹具和浏览器上下文，不连接真实题库。它和 `benchmark.py` 都直接服务根目录 `dist/`；必须先完成构建。`benchmark.py` 默认三次计时取中位数，结果取决于机器、缓存和浏览器负载，是实测证据，不是跨设备 SLA。

若受环境限制无法启动子进程、管道或写入临时目录，应在正常的本地终端运行上述命令。Rust 测试、打包脚本对临时目录有真实需求，应让 `TEMP`、`TMP`、`TMPDIR` 指向可写目录；不要修改断言把环境失败记为通过。当前 Windows 验证记录与未完成的故障注入边界见 [`docs/OPTIMIZATION.md`](docs/OPTIMIZATION.md)。单元测试、浏览器 PASS 或数据库编码完成都不等于真实桌面安装包的全链路验收。

## Windows 构建与发布

在根目录运行 `.\build-windows.ps1` 或双击 [`build-windows.cmd`](build-windows.cmd)。默认 `-Target all`：安装锁定依赖（缺少 CLI 时）、执行前端生产构建、编译 Rust release，并产出主程序、NSIS 和 MSI，然后把安装器、更新后的 `一键安装.cmd` 与校验值发布到根部 `release/`。

```powershell
.\build-windows.ps1 -Target app              # 仅主程序 study-questions.exe
.\build-windows.ps1 -Target nsis             # 仅 NSIS 安装包
.\build-windows.ps1 -Target msi              # 仅 MSI 安装包
.\build-windows.ps1 -Target all -NoPublish   # 构建但不复制到 release/
.\build-windows.ps1 -RefreshDependencies     # 重新运行 npm ci
```

脚本从自身所在根目录解析路径，在根目录运行 npm/Tauri，且只修改当前构建进程的环境：

- 存在 `.toolchains/cargo` 与 `.toolchains/rustup` 时优先使用仓库内 Rust 工具链。
- 把本进程的临时目录固定到 `.toolchains/tmp/build-windows`，避免宿主默认临时路径不可写导致链接或打包中断。
- 构建缓存位于根部 `src-tauri/target/`；release 产物和安装器位于其 `release/`、`release/bundle/` 下。不要把缓存目录当发布目录。

`src-tauri/tauri.conf.json` 为 NSIS 与 MSI 同时启用 `offlineInstaller` 类型的 WebView2，并启用静默安装，因此安装器携带运行时。NSIS 保持当前用户安装，`一键安装.cmd` 可为安装器指定独立临时目录。

MSI 打包时，脚本在存在本地 Python 的情况下启动 `scripts/seed-webview2-wix.py`。离线 WebView2 载荷依次从环境变量 `STUDY_WEBVIEW2_RUNTIME`、`.toolchains/webview2-cache/MicrosoftEdgeWebView2RuntimeInstallerX64.exe` 或本机 Tauri 缓存选取；Tauri 清空并重建 `src-tauri/target/release/wix/x64` 后，助手把运行时以硬链接（跨卷时退回原子复制）放入新的 WiX 目录。没有本地载荷时沿用 Tauri 原有流程，能否离线完成取决于其缓存和网络。

版本更新时同步修改 `package.json`、`package-lock.json` 的根包版本、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`，并记录到 `CHANGELOG.md`；应用「关于」的版本来自根包信息。修改源码后要重新运行构建脚本才会更新安装包；现有 `release/` 中的 `1.2.0` 安装器不包含更新日志「未发布」中的离线 AI 转换导入改进。

## 文档维护

- `README.md` 只写面向用户的安装、使用、导入、备份和恢复；不要加入源码地图、构建命令或内部实现细节。
- `DEVELOPMENT.md` 写环境、架构、数据契约、测试、构建与发布；命令始终以仓库根目录为基准。
- `CHANGELOG.md` 写各版本对用户可见的改动与验证；`docs/` 保留优化方案、历史计划和按日期记录的验收边界。
- 移动源码或资源时同步检查 `vite.config.ts`、规范嵌入路径、测试夹具路径、原生配置中的相对路径、E2E 的 `ROOT` / `DIST` 定位和 PowerShell 构建入口。不要用目录软链接掩盖旧路径依赖。
