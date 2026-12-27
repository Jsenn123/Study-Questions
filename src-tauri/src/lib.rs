//! 在线刷题 —— Tauri 2 桌面壳（Rust 侧）
//!
//! 职责：
//! 1. 无边框主窗口的创建与恢复：启动时读取 `app_data_dir/win-state.json`，
//!    把上次的位置与尺寸应用到主窗口（离屏时回退到主显示器居中），再显示窗口。
//! 2. 窗口状态持久化：监听移动/缩放事件更新共享状态，由后台线程去抖 450ms 写盘；
//!    关闭窗口时同步落盘一次，保证最后一次移动/缩放不丢失。
//! 3. 原生文件读写命令：`read_text_file` / `write_text_file`，供前端导入/导出题库。
//!    文件选择与保存对话框由 tauri-plugin-dialog 提供。
//!
//! 坐标约定：状态文件保存的是**物理像素**（Windows 虚拟桌面坐标系），
//! 不经过 DPI 换算，多显示器 / 不同缩放比例下恢复的位置与大小保持稳定。

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

/// 导入题库文本文件的大小上限（字节）。
const MAX_IMPORT_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// 窗口最小尺寸（逻辑像素，与 tauri.conf.json 的 minWidth / minHeight 一致）。
const MIN_WINDOW_WIDTH: u32 = 720;
const MIN_WINDOW_HEIGHT: u32 = 560;
/// 状态文件中的尺寸合法上限（防御脏数据导致窗口异常巨大）。
const MAX_WINDOW_SIDE: u32 = 20_000;
/// 去抖窗口：最后一次移动/缩放事件后静默这么久才写盘。
const PERSIST_DEBOUNCE: Duration = Duration::from_millis(450);
const MAX_VAULT_BYTES: usize = 128 * 1024 * 1024;

/// 持久化的窗口状态（物理像素坐标与尺寸）。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1100,
            height: 760,
            x: 100,
            y: 100,
        }
    }
}

/// 由 Tauri 托管的窗口跟踪器：共享状态 + 去抖通知通道 + 状态文件路径。
struct WindowTracker {
    state: Arc<Mutex<Option<WindowState>>>,
    /// mpsc::Sender 不是 Sync，放进 Mutex 以满足 Tauri State 的 Send + Sync 要求。
    tx: Mutex<Sender<()>>,
    path: Option<PathBuf>,
}

impl WindowTracker {
    /// 通知后台写盘线程：有新的窗口几何状态（线程内部继续去抖）。
    fn notify(&self) {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(());
        }
    }
}

/// 读取并校验状态文件；文件不存在、内容损坏或尺寸明显异常时返回 None。
fn load_window_state(path: &Path) -> Option<WindowState> {
    let text = fs::read_to_string(path).ok()?;
    let state: WindowState = serde_json::from_str(&text).ok()?;
    if state.width < MIN_WINDOW_WIDTH
        || state.height < MIN_WINDOW_HEIGHT
        || state.width > MAX_WINDOW_SIDE
        || state.height > MAX_WINDOW_SIDE
    {
        return None;
    }
    Some(state)
}

/// 把窗口状态写入 JSON 文件（父目录不存在时自动创建）。失败时静默忽略：
/// 窗口状态只是使用体验优化，不应影响应用运行。
fn persist_window_state(path: &Path, state: &WindowState) {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = fs::write(path, json);
    }
}

/// 如果保存的位置已经不在任何显示器可见范围内（例如外接屏被拔掉），
/// 把窗口收回到主显示器工作区并居中；仍可见时保持原样不动。
fn fit_state_to_monitors(window: &WebviewWindow, state: &mut WindowState) -> bool {
    let monitors = match window.available_monitors() {
        Ok(list) if !list.is_empty() => list,
        _ => return false,
    };
    const VISIBLE_MARGIN_X: i32 = 80;
    const VISIBLE_MARGIN_Y: i32 = 40;
    let is_visible = monitors.iter().any(|monitor| {
        let area = monitor.position();
        let size = monitor.size();
        let right = state.x.saturating_add(state.width as i32);
        let bottom = state.y.saturating_add(state.height as i32);
        let area_right = area.x.saturating_add(size.width as i32);
        let area_bottom = area.y.saturating_add(size.height as i32);
        right > area.x + VISIBLE_MARGIN_X
            && state.x < area_right - VISIBLE_MARGIN_X
            && bottom > area.y + VISIBLE_MARGIN_Y
            && state.y < area_bottom - VISIBLE_MARGIN_Y
    });
    if is_visible {
        return false;
    }

    if let Ok(Some(primary)) = window.primary_monitor() {
        let area = primary.position();
        let size = primary.size();
        state.width = state.width.min(size.width.max(MIN_WINDOW_WIDTH));
        state.height = state.height.min(size.height.max(MIN_WINDOW_HEIGHT));
        state.x = area.x + ((size.width as i32 - state.width as i32) / 2).max(0);
        state.y = area.y + ((size.height as i32 - state.height as i32) / 2).max(0);
        return true;
    }
    false
}

/// 从当前窗口读取物理尺寸与位置（启动时用于初始化首次运行的状态）。
fn capture_initial_state(window: &WebviewWindow) -> Option<WindowState> {
    let size = window.inner_size().ok()?;
    let position = window.outer_position().ok()?;
    Some(WindowState {
        width: size.width,
        height: size.height,
        x: position.x,
        y: position.y,
    })
}

/// 后台写盘线程：首次通知后开始计时；450ms 内若又有新通知则重新计时，
/// 直到安静下来才把最新状态写入磁盘。发送端全部释放后线程退出。
fn spawn_writer(
    rx: Receiver<()>,
    state: Arc<Mutex<Option<WindowState>>>,
    path: Option<PathBuf>,
) {
    thread::spawn(move || loop {
        match rx.recv() {
            Ok(()) => {}
            Err(_) => break,
        }
        loop {
            match rx.recv_timeout(PERSIST_DEBOUNCE) {
                Ok(()) => continue,
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        if let Some(path) = path.as_deref() {
            if let Ok(guard) = state.lock() {
                if let Some(snapshot) = guard.as_ref() {
                    persist_window_state(path, snapshot);
                }
            }
        }
    });
}

/// 原生读取文本文件：校验普通文件与大小上限，去掉 UTF-8 BOM，要求有效 UTF-8。
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let file_path = PathBuf::from(&path);
    let metadata = fs::metadata(&file_path).map_err(|err| format!("读取文件失败：{err}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件".to_string());
    }
    if metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "文件过大（上限 {} MB）",
            MAX_IMPORT_FILE_BYTES / 1024 / 1024
        ));
    }
    let bytes = fs::read(&file_path).map_err(|err| format!("读取文件失败：{err}"))?;
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    std::str::from_utf8(bytes)
        .map(|text| text.to_owned())
        .map_err(|_| "文件不是有效的 UTF-8 文本".to_string())
}

/// 读取待导入资料的原始字节；通过原始 IPC 响应传输，避免 JSON 数字数组膨胀。
#[tauri::command]
fn read_document_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let file_path = PathBuf::from(&path);
    let metadata = fs::metadata(&file_path).map_err(|err| format!("读取文件失败：{err}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是文件".to_string());
    }
    if metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!("文件过大（上限 {} MB）", MAX_IMPORT_FILE_BYTES / 1024 / 1024));
    }
    fs::read(&file_path).map(tauri::ipc::Response::new).map_err(|err| format!("读取文件失败：{err}"))
}

fn import_workspace_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|dir| dir.join("import-workspace.json"))
        .map_err(|err| format!("无法定位应用数据目录：{err}"))
}

#[tauri::command]
fn load_import_workspace(app: AppHandle) -> Result<Option<String>, String> {
    let path = import_workspace_path(&app)?;
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("读取导入草稿失败：{err}")),
    }
}

#[tauri::command]
fn save_import_workspace(app: AppHandle, contents: String) -> Result<(), String> {
    const MAX_WORKSPACE_BYTES: usize = 64 * 1024 * 1024;
    if contents.len() > MAX_WORKSPACE_BYTES { return Err("导入草稿超过 64 MB 上限，请清理旧任务".to_string()); }
    let path = import_workspace_path(&app)?;
    let parent = path.parent().ok_or("应用数据路径无效")?;
    fs::create_dir_all(parent).map_err(|err| format!("创建导入草稿目录失败：{err}"))?;
    let sequence = NEXT_TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".import-workspace.{}.{sequence}.tmp", std::process::id()));
    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, &path)
    })();
    if let Err(err) = write_result { let _ = fs::remove_file(&tmp); return Err(format!("保存导入草稿失败：{err}")); }
    Ok(())
}

/// 原生写入文本文件（UTF-8）；父目录不存在时自动创建。
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    let file_path = PathBuf::from(&path);
    if let Some(parent) = file_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| format!("创建目录失败：{err}"))?;
        }
    }
    fs::write(&file_path, contents.as_bytes()).map_err(|err| format!("写入文件失败：{err}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultFiles {
    primary: Option<String>,
    backup: Option<String>,
    primary_present: bool,
    backup_present: bool,
    issue: Option<String>,
}

fn vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("vault").join("vault.json"))
        .map_err(|err| format!("无法定位应用数据目录：{err}"))
}

static NEXT_TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

struct SnapshotProbe {
    text: Option<String>,
    present: bool,
    issue: Option<String>,
}

/// 区分为“不存在”和“存在但不可读”：后者必须让前端进入写入保护，不能当作首次启动。
fn probe_snapshot(path: &Path) -> SnapshotProbe {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return SnapshotProbe { text: None, present: false, issue: None };
        }
        Err(err) => {
            return SnapshotProbe {
                text: None,
                present: true,
                issue: Some(format!("检查快照失败：{err}")),
            };
        }
    };
    if !metadata.is_file() {
        return SnapshotProbe {
            text: None,
            present: true,
            issue: Some("快照路径不是普通文件".to_string()),
        };
    }
    if metadata.len() > MAX_VAULT_BYTES as u64 {
        return SnapshotProbe {
            text: None,
            present: true,
            issue: Some("快照超过 128 MB 上限".to_string()),
        };
    }
    match fs::read(path) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => SnapshotProbe { text: Some(text), present: true, issue: None },
            Err(_) => SnapshotProbe {
                text: None,
                present: true,
                issue: Some("快照不是有效的 UTF-8 文本".to_string()),
            },
        },
        Err(err) => SnapshotProbe {
            text: None,
            present: true,
            issue: Some(format!("读取快照失败：{err}")),
        },
    }
}

fn load_vault_from_path(path: &Path) -> VaultFiles {
    let primary = probe_snapshot(path);
    let backup = probe_snapshot(&path.with_extension("json.bak"));
    VaultFiles {
        primary: primary.text,
        backup: backup.text,
        primary_present: primary.present,
        backup_present: backup.present,
        issue: primary.issue.or_else(|| backup.issue.clone()),
    }
}

#[tauri::command]
fn load_vault(app: AppHandle) -> Result<VaultFiles, String> {
    Ok(load_vault_from_path(&vault_path(&app)?))
}

fn temporary_snapshot_path(path: &Path) -> Result<PathBuf, String> {
    let parent = path.parent().ok_or("快照路径缺少父目录")?;
    let file_name = path
        .file_name()
        .ok_or("快照路径缺少文件名")?
        .to_string_lossy();
    let sequence = NEXT_TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(".{file_name}.{}.{sequence}.tmp", std::process::id())))
}

/// 独立临时文件：只写新文件，完整写入并 sync 之后才允许替换任何现有快照。
fn write_temporary_snapshot(path: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let tmp = temporary_snapshot_path(path)?;
    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入临时快照失败：{err}"));
    }
    Ok(tmp)
}

fn activate_initial_snapshot(tmp: &Path, primary: &Path) -> Result<(), String> {
    fs::rename(tmp, primary).map_err(|err| format!("启用首个快照失败：{err}"))
}

/// 先把当前主文件完整复制到独立临时备份并 fsync，再原子覆盖上一版备份。
/// 备份失败时主文件从未被改动；切换失败时旧主文件也仍在原位。
fn stage_backup_snapshot(primary: &Path, backup: &Path) -> Result<PathBuf, String> {
    let tmp_backup = temporary_snapshot_path(backup)?;
    let result = (|| -> std::io::Result<()> {
        let mut source = fs::File::open(primary)?;
        let mut target = OpenOptions::new().write(true).create_new(true).open(&tmp_backup)?;
        std::io::copy(&mut source, &mut target)?;
        target.sync_all()
    })();
    if let Err(err) = result {
        let _ = fs::remove_file(&tmp_backup);
        return Err(format!("备份上一版快照失败，主文件保持不变：{err}"));
    }
    Ok(tmp_backup)
}

fn swap_snapshot(tmp: &Path, primary: &Path, backup: &Path) -> Result<(), String> {
    // 不先移走主文件。备份是旧主的完整副本，替换后主路径由新快照原子覆盖。
    // std::fs::rename 在 Windows 使用 MoveFileExW(REPLACE_EXISTING)，在 Unix 使用 rename(2)，
    // 同目录内替换不会留下主文件缺失的窗口；不使用 ReplaceFileW 的备份目标语义。
    let staged_backup = stage_backup_snapshot(primary, backup)?;
    if let Err(err) = fs::rename(&staged_backup, backup) {
        let _ = fs::remove_file(&staged_backup);
        return Err(format!("切换备份失败，主文件保持不变：{err}"));
    }
    if let Err(err) = fs::rename(tmp, primary) {
        return Err(format!("切换快照失败，上一版主文件保持不变：{err}"));
    }
    Ok(())
}

/// 快照写入：校验 → 独立临时文件写入并 fsync → 原子切换主文件与上一版备份。
/// 替换动作可注入以测试失败路径；只有全部成功才返回 Ok，调用者据此刻标记“已保存”。
fn persist_vault_atomic_with<F>(path: &Path, bytes: &[u8], activate: F) -> Result<(), String>
where
    F: FnOnce(&Path, &Path, &Path) -> Result<(), String>,
{
    if bytes.len() > MAX_VAULT_BYTES {
        return Err("学习数据快照超过 128 MB 上限".to_string());
    }
    let parent = path.parent().ok_or("快照路径缺少父目录")?;
    fs::create_dir_all(parent).map_err(|err| format!("创建快照目录失败：{err}"))?;
    let tmp = write_temporary_snapshot(path, bytes)?;
    let backup = path.with_extension("json.bak");
    let activation = match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => activate(&tmp, path, &backup),
        Ok(_) => Err("主快照路径不是普通文件".to_string()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => activate_initial_snapshot(&tmp, path),
        Err(err) => Err(format!("检查现有快照失败：{err}")),
    };
    if let Err(err) = activation {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    // 让目录项尽早稳定；部分平台不支持目录 fsync，忽略该增强步骤的结果。
    if let Ok(directory) = fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

fn persist_vault_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    persist_vault_atomic_with(path, bytes, swap_snapshot)
}

/// 关于页的固定项目地址；不接收前端传入的任意 URL。
const REPOSITORY_URL: &str = "https://github.com/Jsenn123/Study-Questions";

/// 只构造系统 URL 处理器命令；项目地址固定，不接受前端传入的 URL。
fn repository_launch_command() -> std::process::Command {
    use std::process::Command;

    if cfg!(target_os = "windows") {
        // Windows 自带的 URL 处理器会交给用户当前设置的默认浏览器。
        let mut command = Command::new("rundll32.exe");
        command.args(["url.dll,FileProtocolHandler", REPOSITORY_URL]);
        command
    } else if cfg!(target_os = "macos") {
        let mut command = Command::new("open");
        command.arg(REPOSITORY_URL);
        command
    } else {
        let mut command = Command::new("xdg-open");
        command.arg(REPOSITORY_URL);
        command
    }
}

#[tauri::command]
fn open_repository_url() -> Result<(), String> {
    repository_launch_command()
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开默认浏览器失败：{error}"))
}

#[tauri::command]
fn save_vault(app: AppHandle, contents: String) -> Result<(), String> {
    let path = vault_path(&app)?;
    persist_vault_atomic(&path, contents.as_bytes())
}

/// 应用入口（由 main.rs 调用）。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_text_file, read_document_bytes, write_text_file, load_import_workspace, save_import_workspace, load_vault, save_vault, open_repository_url])
        .setup(|app| {
            let before = std::time::Instant::now();
            let state_path = app
                .path()
                .app_data_dir()
                .ok()
                .map(|dir| dir.join("win-state.json"));

            let window = app
                .get_webview_window("main")
                .ok_or("main window not found")?;

            // 启动时恢复上次保存的窗口状态（仅当窗口处于普通、非最大化状态时保存）
            let mut restored: Option<WindowState> = None;
            if let Some(saved) = state_path.as_deref().and_then(load_window_state) {
                let mut state = saved;
                fit_state_to_monitors(&window, &mut state);
                let _ = window.set_size(PhysicalSize::new(state.width, state.height));
                let _ = window.set_position(PhysicalPosition::new(state.x, state.y));
                restored = Some(state);
            }

            // 配置里窗口为 visible:false，等尺寸/位置应用完毕再显示，避免闪烁
            let _ = window.show();
            let initial_state = restored
                .or_else(|| capture_initial_state(&window))
                .unwrap_or_default();

            let state = Arc::new(Mutex::new(Some(initial_state)));
            let (tx, rx) = mpsc::channel::<()>();
            spawn_writer(rx, Arc::clone(&state), state_path.clone());
            app.manage(WindowTracker {
                state,
                tx: Mutex::new(tx),
                path: state_path,
            });

            eprintln!("[study-questions] setup completed in {:?}", before.elapsed());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let Some(tracker) = window.try_state::<WindowTracker>() else {
                return;
            };
            match event {
                WindowEvent::Moved(position) => {
                    // 最大化 / 最小化 / 全屏时 Windows 也会派发移动与缩放事件，
                    // 这些不是用户期望记住的「普通窗口」几何状态，直接忽略。
                    if window.is_minimized().unwrap_or(false)
                        || window.is_maximized().unwrap_or(false)
                        || window.is_fullscreen().unwrap_or(false)
                    {
                        return;
                    }
                    if let Ok(mut guard) = tracker.state.lock() {
                        if let Some(state) = guard.as_mut() {
                            state.x = position.x;
                            state.y = position.y;
                            drop(guard);
                            tracker.notify();
                        }
                    }
                }
                WindowEvent::Resized(size) => {
                    if window.is_minimized().unwrap_or(false)
                        || window.is_maximized().unwrap_or(false)
                        || window.is_fullscreen().unwrap_or(false)
                    {
                        return;
                    }
                    if let Ok(mut guard) = tracker.state.lock() {
                        if let Some(state) = guard.as_mut() {
                            state.width = size.width;
                            state.height = size.height;
                            drop(guard);
                            tracker.notify();
                        }
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    // 关闭前同步落盘一次：确保最后一次移动/缩放发生在去抖窗口内也不会丢失；
                    // 若此时是最大化/最小化/全屏，保存的是此前最后一个普通窗口状态。
                    if let Ok(mut guard) = tracker.state.lock() {
                        let normal = !window.is_minimized().unwrap_or(false)
                            && !window.is_maximized().unwrap_or(false)
                            && !window.is_fullscreen().unwrap_or(false);
                        if normal {
                            if let (Ok(position), Ok(size)) =
                                (window.outer_position(), window.inner_size())
                            {
                                if let Some(state) = guard.as_mut() {
                                    state.x = position.x;
                                    state.y = position.y;
                                    state.width = size.width;
                                    state.height = size.height;
                                }
                            }
                        }
                        if let (Some(path), Some(state)) = (tracker.path.as_deref(), guard.as_ref())
                        {
                            persist_window_state(path, state);
                        }
                    }
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// 每个测试独立的临时目录，Drop 时自动清理。
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "study-questions-{tag}-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn join(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_state() -> WindowState {
        WindowState {
            width: 1280,
            height: 800,
            x: -960,
            y: 40,
        }
    }

    #[test]
    fn persist_creates_parent_dirs_and_round_trips() {
        let dir = TempDir::new("persist");
        let path = dir.join("nested").join("deeper").join("win-state.json");
        let saved = sample_state();
        persist_window_state(&path, &saved);
        let loaded = load_window_state(&path).expect("state should load");
        assert_eq!(loaded.width, 1280);
        assert_eq!(loaded.height, 800);
        assert_eq!(loaded.x, -960);
        assert_eq!(loaded.y, 40);
    }

    #[test]
    fn load_rejects_missing_or_corrupt_files() {
        let dir = TempDir::new("corrupt");
        assert!(load_window_state(&dir.join("missing.json")).is_none());
        let broken = dir.join("broken.json");
        fs::write(&broken, "{ not json").unwrap();
        assert!(load_window_state(&broken).is_none());
    }

    #[test]
    fn load_rejects_out_of_range_geometry() {
        let dir = TempDir::new("range");
        let cases = [
            (MIN_WINDOW_WIDTH - 1, 800),
            (1280, MIN_WINDOW_HEIGHT - 1),
            (MAX_WINDOW_SIDE + 1, 800),
            (1280, MAX_WINDOW_SIDE + 1),
        ];
        for (index, (width, height)) in cases.iter().enumerate() {
            let path = dir.join(&format!("bad-{index}.json"));
            let state = WindowState {
                width: *width,
                height: *height,
                x: 0,
                y: 0,
            };
            fs::write(&path, serde_json::to_string(&state).unwrap()).unwrap();
            assert!(load_window_state(&path).is_none(), "case {index} should be rejected");
        }
        let path = dir.join("boundary.json");
        let boundary = WindowState {
            width: MIN_WINDOW_WIDTH,
            height: MIN_WINDOW_HEIGHT,
            x: 0,
            y: 0,
        };
        fs::write(&path, serde_json::to_string(&boundary).unwrap()).unwrap();
        assert!(load_window_state(&path).is_some());
    }

    #[test]
    fn read_text_file_strips_utf8_bom() {
        let dir = TempDir::new("bom");
        let path = dir.join("bank.md");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice("示例题库\n".as_bytes());
        fs::write(&path, bytes).unwrap();
        let text = read_text_file(path.to_string_lossy().into_owned()).unwrap();
        assert_eq!(text, "示例题库\n");
    }

    #[test]
    fn read_text_file_reports_bad_inputs() {
        let dir = TempDir::new("errors");
        let binary = dir.join("binary.md");
        fs::write(&binary, [0xFF_u8, 0xFE, 0xFD]).unwrap();
        assert_eq!(
            read_text_file(binary.to_string_lossy().into_owned()).unwrap_err(),
            "文件不是有效的 UTF-8 文本"
        );
        assert_eq!(
            read_text_file(dir.0.to_string_lossy().into_owned()).unwrap_err(),
            "所选路径不是文件"
        );
        let missing = read_text_file(dir.join("nope.md").to_string_lossy().into_owned()).unwrap_err();
        assert!(missing.starts_with("读取文件失败："));
    }

    #[test]
    fn write_text_file_creates_parents_and_writes_utf8() {
        let dir = TempDir::new("write");
        let path = dir.join("a").join("b").join("out.md");
        let contents = "# 标题\n\n题库正文\n".to_string();
        write_text_file(path.to_string_lossy().into_owned(), contents.clone()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), contents);
    }

    #[test]
    fn writer_persists_latest_snapshot_asynchronously() {
        let dir = TempDir::new("writer");
        let path = dir.join("win-state.json");
        let state = Arc::new(Mutex::new(Some(sample_state())));
        let (tx, rx) = mpsc::channel::<()>();
        spawn_writer(rx, Arc::clone(&state), Some(path.clone()));

        tx.send(()).unwrap();
        {
            let mut guard = state.lock().unwrap();
            let snapshot = guard.as_mut().unwrap();
            snapshot.width = 1440;
            snapshot.height = 900;
            snapshot.x = 120;
            snapshot.y = 60;
        }
        tx.send(()).unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let saved = loop {
            if let Some(saved) = load_window_state(&path) {
                break saved;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "后台写盘线程未在预期时间内落盘"
            );
            thread::sleep(Duration::from_millis(25));
        };
        assert_eq!(saved.width, 1440);
        assert_eq!(saved.height, 900);
        assert_eq!(saved.x, 120);
        assert_eq!(saved.y, 60);
        drop(tx);
    }

    #[test]
    fn vault_atomic_snapshot_preserves_previous_version() {
        let dir = TempDir::new("vault-atomic");
        let path = dir.join("vault").join("vault.json");
        let backup = path.with_extension("json.bak");
        let has_temporary_files = |dir: &TempDir| {
            fs::read_dir(&dir.0)
                .unwrap()
                .chain(fs::read_dir(path.parent().unwrap()).unwrap())
                .filter_map(Result::ok)
                .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
        };

        persist_vault_atomic(&path, b"version-one").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "version-one");
        assert!(!backup.exists(), "首次保存不应伪造一个不存在的上一版");
        assert!(!has_temporary_files(&dir));

        persist_vault_atomic(&path, b"version-two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "version-two");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "version-one");

        persist_vault_atomic(&path, b"version-three").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "version-three");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "version-two");
        assert!(!has_temporary_files(&dir));

        assert!(persist_vault_atomic(&path, &vec![0_u8; MAX_VAULT_BYTES + 1]).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "version-three");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "version-two");
        assert!(!has_temporary_files(&dir));
    }

    #[test]
    fn vault_swap_failure_keeps_primary_and_previous_backup() {
        let dir = TempDir::new("vault-swap-failure");
        let path = dir.join("vault.json");
        let backup = path.with_extension("json.bak");
        persist_vault_atomic(&path, b"version-one").unwrap();
        persist_vault_atomic(&path, b"version-two").unwrap();

        let inject_failure = |tmp: &Path, primary: &Path, previous: &Path| {
            assert_eq!(fs::read_to_string(tmp).unwrap(), "version-three");
            assert_eq!(fs::read_to_string(primary).unwrap(), "version-two");
            assert_eq!(fs::read_to_string(previous).unwrap(), "version-one");
            Err("注入的替换失败".to_string())
        };
        let error = persist_vault_atomic_with(&path, b"version-three", inject_failure).unwrap_err();
        assert_eq!(error, "注入的替换失败");
        assert_eq!(fs::read_to_string(&path).unwrap(), "version-two");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "version-one");
        let temporary_left = fs::read_dir(&dir.0)
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!temporary_left, "失败后必须清理本次独立临时文件");
    }

    #[test]
    fn vault_probe_reports_corruption_without_hiding_usable_backup() {
        let dir = TempDir::new("vault-probe");
        let path = dir.join("vault.json");
        let backup = path.with_extension("json.bak");

        let empty = load_vault_from_path(&path);
        assert!(!empty.primary_present && !empty.backup_present);
        assert!(empty.primary.is_none() && empty.backup.is_none() && empty.issue.is_none());

        fs::write(&path, [0xFF_u8, 0xFE]).unwrap();
        fs::write(&backup, b"usable-backup").unwrap();
        let recovered = load_vault_from_path(&path);
        assert!(recovered.primary_present && recovered.backup_present);
        assert!(recovered.primary.is_none(), "已损坏的主文件不应伪装成正常主快照");
        assert_eq!(recovered.backup.as_deref(), Some("usable-backup"));
        assert!(recovered.issue.as_deref().unwrap().contains("UTF-8"));

        fs::write(&backup, [0xFD_u8, 0xFF]).unwrap();
        let both_broken = load_vault_from_path(&path);
        assert!(both_broken.primary_present && both_broken.backup_present);
        assert!(both_broken.primary.is_none() && both_broken.backup.is_none());
        assert!(both_broken.issue.is_some());

        let oversized = dir.join("oversized.json");
        fs::File::create(&oversized).unwrap().set_len(MAX_VAULT_BYTES as u64 + 1).unwrap();
        let rejected = load_vault_from_path(&oversized);
        assert!(rejected.primary_present);
        assert!(rejected.primary.is_none());
        assert!(rejected.issue.as_deref().unwrap().contains("128 MB"));
    }

    #[test]
    fn repository_command_hands_the_fixed_https_url_to_the_system_opener() {
        let command = repository_launch_command();
        let args: Vec<_> = command.get_args().collect();
        #[cfg(target_os = "windows")]
        {
            assert_eq!(command.get_program(), "rundll32.exe");
            assert_eq!(args, vec!["url.dll,FileProtocolHandler", REPOSITORY_URL]);
        }
        #[cfg(target_os = "macos")]
        {
            assert_eq!(command.get_program(), "open");
            assert_eq!(args, vec![REPOSITORY_URL]);
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            assert_eq!(command.get_program(), "xdg-open");
            assert_eq!(args, vec![REPOSITORY_URL]);
        }
        assert!(REPOSITORY_URL.starts_with("https://"));
    }
}
