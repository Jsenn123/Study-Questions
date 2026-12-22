# Study Questions · 在线刷题

本地优先的 Markdown 题库工作台，使用 **TypeScript + Vite + Rust / Tauri 2**。题库、草稿、学习记录都存在本机，无需账号或联网服务。当前代码库只维护 Tauri 主线。

## Windows 安装包

最终构建位于 [`release/`](release/)：

| 文件 | 用途 |
| --- | --- |
| [`在线刷题_1.0.2_x64-setup.exe`](release/在线刷题_1.0.2_x64-setup.exe) | NSIS 安装包，当前用户安装，推荐 |
| [`在线刷题_1.0.2_x64_zh-CN.msi`](release/在线刷题_1.0.2_x64_zh-CN.msi) | MSI 安装包，适合以系统安装服务部署 |
| [`一键安装.cmd`](release/一键安装.cmd) | 为安装器指定独立临时目录后启动 NSIS 安装包 |

安装包由 `1.0.2` 源码实际编译，版本号 `1.0.2`。两种安装包都内置 WebView2 离线安装器，新电脑安装时无需额外下载运行时。[`release/SHA256SUMS.txt`](release/SHA256SUMS.txt) 记录完整性校验值。`release/` 是本地交付目录，不进入源码版本控制。

## 功能

- 七种题型：单选、多选、判断、有序或乱序填空、代码选择、代码填空、编程自评。
- 即时反馈与整轮交卷，结果页、可复现专项训练、错题卷导出与 1 / 3 / 7 / 14 天复习调度。
- 活动草稿、上一轮草稿、稳定题目身份、版本化完整备份、损坏锁定、回收站与历史恢复。
- 导入预览、Markdown 结构化编辑、行号与软换行、可撤销的代码作答编辑器。
- 左侧答题卡区分答对、答错与中性回顾状态；设置内提供项目介绍、版本和 GitHub 地址的「关于」弹层。
- 720 题夹具下的局部 DOM 刷新、分页折叠结果与按需语法着色；亮暗主题和键盘操作。

## 开发

要求 Node.js ≥ 20、Rust ≥ 1.77.2（MSVC）、WebView2；端到端脚本另需 Python 3、Playwright 和本机 Chrome 或 Edge。

```powershell
cd tauri
npm ci
npm run tauri dev
npm run typecheck
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

完整功能口径、代码地图、存档恢复规则与回归命令见 [Tauri 开发手册](tauri/README.md)。各版本修复见 [更新日志](CHANGELOG.md)；优化过程、实测结果和尚未验证的边界见 [方案与验收记录](docs/OPTIMIZATION.md)。

## 代码库结构

```text
Study-Questions/
├── README.md                  项目入口
├── CHANGELOG.md               版本更新日志
├── release/                   Windows 最终安装包与校验值
├── docs/OPTIMIZATION.md       优化方案、实测与清理记录
├── md/
│   ├── FORMAT.md              Markdown 题库格式
│   ├── sample.md              七种题型示例
│   └── 软件测试题库.md         本地题库，保留
└── tauri/
    ├── src/                   TypeScript 前端领域与界面
    ├── public/                离线图标与 highlight.js 语言包
    ├── tests/                 Vitest 单元与视图回归
    ├── e2e/                   真实 Chromium 冒烟与性能夹具
    ├── src-tauri/             Rust 桌面壳、存档与打包配置
    ├── package.json           唯一 npm 脚本与依赖入口
    └── README.md              Tauri 开发手册
```

旧版 Electron 源码、依赖、构建产物及混用的包管理文件已退役。Git 历史保留原始提交用于回滚，不再包含于当前工作树或构建链路。
