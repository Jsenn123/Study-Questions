/**
 * Electron 主进程入口
 *
 * 职责：创建应用窗口并加载 index.html。
 * 界面逻辑全部在渲染进程中（JS/app.js），此处不做任何业务处理。
 *
 * 窗口采用无边框 + 原生窗口按钮覆盖（titleBarStyle/titleBarOverlay）：
 * 标题栏由页面自行绘制（见 index.html 的 .titlebar），右上角的最小化 / 最大化 /
 * 关闭仍由系统绘制，因此既不是系统标题栏那么呆板，又保留了原生窗口的观感与行为。
 * 页面切换主题时通过 IPC 同步窗口按钮的配色（见 preload.js）。
 */
const { app, BrowserWindow, ipcMain, Menu } = require("electron");
const path = require("path");
const fs = require("fs");

const INDEX = path.join(__dirname, "index.html");
// 应用图标（窗口左上角 / 任务栏）。源文件是 assets/icon.svg，由 `npm run icon` 生成位图
const ICON = path.join(__dirname, "assets", "icon.png");

// 标题栏配色，须与 css/style.css 中的 --bg-card / --text-secondary 保持一致
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_COLOR = {
  light: { color: "#ffffff", symbolColor: "#5b6472" },
  dark: { color: "#151a21", symbolColor: "#9aa5b1" },
};
// 窗口底色，与 CSS 的 --bg-primary 一致，避免加载与缩放时闪白
const WINDOW_BG = { light: "#f5f6f8", dark: "#0e1116" };

let win = null;

// 请求尺寸与实测尺寸之差。
// Windows 会给无边框窗口加一圈不可见的拉伸边框，于是 getBounds() 会比构造时请求的
// 宽高大几个像素。若把实测值直接存下来、下次再当请求值传回去，窗口每启动一次就会
// 长大一点。这里在窗口创建后测出该偏差，保存时反向扣除，使「存 → 取 → 存」成为不动点。
let sizeDelta = null;
// 本次构造请求的尺寸，measureSizeDelta 以它为基准
let requestedSize = { w: 1100, h: 760 };

// ---- 窗口尺寸/位置记忆 ----

function statePath() {
  return path.join(app.getPath("userData"), "win-state.json");
}
// 读取上次的窗口位置与尺寸；首次启动或文件损坏时返回 null（使用默认值）
function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), "utf8"));
    if (
      s &&
      Number.isFinite(s.width) &&
      Number.isFinite(s.height) &&
      Number.isFinite(s.x) &&
      Number.isFinite(s.y)
    ) {
      return s;
    }
  } catch (e) {
    /* 首次启动没有该文件，属正常情况 */
  }
  return null;
}
// 记录当前窗口位置与尺寸；最小化 / 全屏状态下的 bounds 无意义，跳过。
// 拖动窗口会高频触发 resize/move，故写文件由 scheduleWindowStateSave 去抖。
function saveWindowState() {
  saveTimer = null;
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen())
    return;
  // 偏差尚未测出时宁可不写：写下去的是未经换算的实测值，反而会让窗口逐次变大
  if (!sizeDelta) return;
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(
      statePath(),
      JSON.stringify({
        x: b.x,
        y: b.y,
        width: b.width - sizeDelta.w,
        height: b.height - sizeDelta.h,
      }),
    );
  } catch (e) {}
}

let saveTimer = null;
function scheduleWindowStateSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWindowState, 400);
}

// 测出「实测 bounds − 构造请求值」，保存时扣除（见 sizeDelta）。
// 只在未最大化 / 未全屏时测量，否则 getNormalBounds 与请求值对不上。
function measureSizeDelta() {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
  const b = win.getNormalBounds();
  sizeDelta = { w: b.width - requestedSize.w, h: b.height - requestedSize.h };
}

// ---- 窗口创建 ----

function createWindow() {
  const saved = loadWindowState();
  // 本次构造请求的尺寸，供 measureSizeDelta 求偏差
  const reqW = saved ? saved.width : 1100;
  const reqH = saved ? saved.height : 760;
  requestedSize = { w: reqW, h: reqH };

  win = new BrowserWindow({
    width: reqW,
    height: reqH,
    x: saved ? saved.x : undefined,
    y: saved ? saved.y : undefined,
    // 低于该尺寸时双栏布局会挤在一起，故设下限（此时 CSS 会切换为单栏）
    minWidth: 720,
    minHeight: 560,
    icon: ICON,
    backgroundColor: WINDOW_BG.light,
    // 等首帧渲染完成再显示，避免看到未套用样式的白页
    show: false,
    titleBarStyle: "hidden",
    titleBarOverlay: Object.assign({ height: TITLEBAR_HEIGHT }, TITLEBAR_COLOR.light),
    webPreferences: {
      // 预加载脚本，仅用于向页面暴露窗口按钮配色接口（见 preload.js）
      preload: path.join(__dirname, "preload.js"),
    },
  });

  win.once("ready-to-show", () => win.show());
  win.loadFile(INDEX);

  // 无菜单后保留 F12 / Ctrl+Shift+I 打开开发者工具，便于排查问题
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const isInspect =
      input.key === "F12" ||
      (input.control && input.shift && input.key.toLowerCase() === "i");
    if (isInspect) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  // 立刻测出尺寸偏差。这里不能用 ready-to-show：窗口显示前系统就可能触发一次 move，
  // 那样会在偏差尚未测出时先把未经换算的尺寸写进状态文件。
  measureSizeDelta();
  win.on("resize", scheduleWindowStateSave);
  win.on("move", scheduleWindowStateSave);
  // 关闭时把去抖中尚未落盘的改动补写一次
  win.on("close", () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveWindowState();
    }
  });
  win.on("closed", () => {
    win = null;
  });
}

// ---- 与渲染进程的协作 ----

// 页面切换主题时同步原生窗口按钮与窗口底色（调用方见 JS/app.js 的 applyTheme）
ipcMain.on("titlebar-theme", (event, theme) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  if (!target || target.isDestroyed()) return;
  const dark = theme === "dark";
  const color = dark ? TITLEBAR_COLOR.dark : TITLEBAR_COLOR.light;
  try {
    // macOS 不支持 titleBarOverlay，此处会抛错，忽略即可
    target.setTitleBarOverlay(Object.assign({ height: TITLEBAR_HEIGHT }, color));
  } catch (e) {}
  try {
    target.setBackgroundColor(dark ? WINDOW_BG.dark : WINDOW_BG.light);
  } catch (e) {}
});

// ---- 生命周期 ----

// 去掉默认菜单（文件/编辑/视图/窗口/帮助），更接近原生应用而非浏览器
Menu.setApplicationMenu(null);

// Windows 下让任务栏把本应用与自己的窗口归为一组（也是固定到任务栏后图标正确的必要条件），
// 取值须与 package.json 的 build.appId 一致
app.setAppUserModelId("com.jsenn123.study-questions");

// Electron 初始化完成后创建窗口
app.whenReady().then(() => {
  createWindow();
});

// 所有窗口关闭后退出应用（macOS 下按平台惯例保留进程）
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// macOS：进程仍在但窗口已全部关闭时，点击 Dock 图标重新创建窗口
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
