/**
 * 在线刷题 —— 桌面壳适配层（Tauri 2）
 *
 * 全部入口都先检查是否运行在 Tauri WebView 中：普通浏览器打开 Vite 页面时
 * 走降级路径，不调用任何原生 API。原生文件读写由 src-tauri 的 Rust 命令完成，
 * 文件选择/保存对话框使用官方 dialog 插件。
 */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

/** 是否运行在 Tauri WebView 中（Tauri 2 会注入 __TAURI_INTERNALS__）。 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && typeof window.__TAURI_INTERNALS__ === "object";
}

/** 给 <html> 打上 is-tauri 标记：样式据此显示页面自绘的窗口按钮。 */
export function initDesktopChrome(): boolean {
  if (!isTauriRuntime()) return false;
  document.documentElement.classList.add("is-tauri");
  return true;
}

/** 最小化窗口。 */
export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

/** 在最大化与还原之间切换。 */
export async function toggleMaximizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().toggleMaximize();
}

/** 请求关闭窗口（Rust 侧的 CloseRequested 处理器会先落盘窗口状态）。 */
export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

/** 项目主页；桌面端由 Rust 交给系统默认浏览器打开。 */
export const REPOSITORY_URL = "https://github.com/Jsenn123/Study-Questions";

export async function openRepositoryUrl(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("open_repository_url");
    return;
  }
  // 浏览器预览中保留普通外链行为；noopener 隔离新页面的 window.opener。
  window.open(REPOSITORY_URL, "_blank", "noopener,noreferrer");
}

/**
 * 同步 html.is-maximized（用于切换最大化/还原图标）。
 * 返回当前是否最大化；不在 Tauri 中返回 false。
 */
export async function syncMaximizedState(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const maximized = await getCurrentWindow().isMaximized();
    document.documentElement.classList.toggle("is-maximized", maximized);
    return maximized;
  } catch {
    return false;
  }
}

/** 监听窗口尺寸变化并同步最大化状态；返回取消监听的函数。 */
export async function watchMaximizedState(): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const win = getCurrentWindow();
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await win.onResized(() => {
      void syncMaximizedState();
    });
  } catch {
    // 监听失败时至少同步一次当前状态
  }
  await syncMaximizedState();
  return () => {
    if (unlisten) unlisten();
  };
}

const browserFiles = new Map<string, File>();
let browserFileSequence = 0;

/** 普通浏览器的导入降级：使用系统文件选择器，内容暂存在当前页面内存中。 */
function pickBrowserFile(accept: string): Promise<string | null> {
  if (typeof document === "undefined" || !document.body) return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.hidden = true;
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) { finish(null); return; }
      const token = `browser-file://${++browserFileSequence}/${file.name}`;
      browserFiles.set(token, file);
      finish(token);
    }, { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** 弹出原生打开对话框，返回选中的 .md 文件路径；取消时返回 null。 */
export async function pickMarkdownFile(): Promise<string | null> {
  if (!isTauriRuntime()) return pickBrowserFile(".md,.markdown,.txt,text/markdown,text/plain");
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Markdown 题库", extensions: ["md", "markdown", "txt"] }],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? (selected[0] ?? null) : selected;
}

/**
 * 资料导入选择器：读取任意受支持文档的原始字节。
 * 文本由导入解码层处理；DOCX 在浏览器/WebView 内解包，不把文件内容送到外部服务。
 */
export async function pickImportDocument(): Promise<{ name: string; bytes: Uint8Array } | null> {
  if (!isTauriRuntime()) {
    if (typeof document === "undefined" || !document.body) return null;
    const file = await new Promise<File | null>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".md,.markdown,.txt,.csv,.tsv,.html,.htm,.json,.docx";
      input.hidden = true;
      let settled = false;
      const finish = (value: File | null) => { if (settled) return; settled = true; input.remove(); resolve(value); };
      input.addEventListener("change", () => finish(input.files?.[0] ?? null), { once: true });
      input.addEventListener("cancel", () => finish(null), { once: true });
      document.body.appendChild(input);
      input.click();
    });
    if (!file) return null;
    return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  const selected = await open({
    multiple: false, directory: false,
    filters: [{ name: "可导入资料", extensions: ["md", "markdown", "txt", "csv", "tsv", "html", "htm", "json", "docx"] }],
  });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return null;
  const data = await invoke<ArrayBuffer>("read_document_bytes", { path });
  return { name: path.split(/[\\/]/).pop() || "导入资料", bytes: new Uint8Array(data) };
}

/** 持久化高级导入草稿到 Tauri 应用数据目录。 */
export async function loadImportWorkspaceFile(): Promise<string | null> {
  return invoke<string | null>("load_import_workspace");
}
export async function saveImportWorkspaceFile(contents: string): Promise<void> {
  await invoke("save_import_workspace", { contents });
}

/** 弹出原生保存对话框，返回目标路径；取消时返回 null。纯文本提示词使用独立的 .txt 过滤器。 */
export async function pickSavePath(defaultName: string, kind: "markdown" | "text" = "markdown"): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const filters = kind === "text"
    ? [{ name: "AI 转换提示词", extensions: ["txt"] }]
    : [{ name: "Markdown 题库", extensions: ["md"] }];
  const selected = await save({
    defaultPath: defaultName,
    filters,
  });
  return selected ?? null;
}

/** 调用 Rust 命令读取 UTF-8 文本文件（自动去掉 BOM）。 */
export async function readTextFile(path: string): Promise<string> {
  if (!isTauriRuntime()) {
    const file = browserFiles.get(path);
    if (!file) throw new Error("文件选择已失效，请重新选择");
    browserFiles.delete(path);
    const text = await file.text();
    return text.replace(/^\uFEFF/, "");
  }
  return invoke<string>("read_text_file", { path });
}

/** 调用 Rust 命令写入 UTF-8 文本文件。 */
export async function writeTextFile(path: string, contents: string): Promise<void> {
  await invoke("write_text_file", { path, contents });
}

export interface NativeVaultFiles {
  primary: string | null;
  backup: string | null;
  /** 主路径/备份路径上是否真的存在文件（即使内容不可读），用于避免把损坏误判成首次启动。 */
  primaryPresent?: boolean;
  backupPresent?: boolean;
  issue?: string | null;
}

/** 应用数据目录中的校验快照；Rust 同时返回上一版备份供完整性失败时恢复。 */
export async function readNativeVault(): Promise<NativeVaultFiles> {
  if (!isTauriRuntime()) return { primary: null, backup: null };
  return invoke<NativeVaultFiles>("load_vault");
}

export async function writeNativeVault(contents: string): Promise<void> {
  await invoke("save_vault", { contents });
}

export async function pickBackupFile(): Promise<string | null> {
  if (!isTauriRuntime()) return pickBrowserFile(".json,.sqbackup,application/json");
  const selected = await open({
    multiple: false, directory: false,
    filters: [{ name: "完整学习备份", extensions: ["json", "sqbackup"] }],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? (selected[0] ?? null) : selected;
}

export async function pickBackupSavePath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return save({
    defaultPath: defaultName,
    filters: [{ name: "完整学习备份", extensions: ["json"] }],
  }) ?? null;
}

/**
 * 原生关闭握手：阻止第一次 CloseRequested，等异步校验快照落盘后再销毁窗口。
 * handler 返回 false 时保持窗口打开，让用户看到“保存失败”而不丢内存状态。
 */
export async function onCloseRequested(handler: () => Promise<boolean>): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const win = getCurrentWindow();
  try {
    let closing = false;
    return await win.onCloseRequested(async (event) => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      try {
        const ok = await handler();
        // "core:window:allow-close" only requests a close and returns to the native event loop.
        // Destroying the already-confirmed-close window needs "core:window:allow-destroy".
        if (ok) await win.destroy();
      } catch (error) {
        console.error("[desktop] window close handshake failed", error);
      } finally {
        closing = false;
      }
    });
  } catch {
    return () => {};
  }
}
