#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs::{self, File};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct BackendInner {
    child: Option<Child>,
    port: u16,
    node_exe: String,
    server_entry: String,
    data_dir: String,
    log_path: String,
    spawn_error: String,
}

struct BackendState(Mutex<BackendInner>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackendDiagnostics {
    port: u16,
    node_exe: String,
    node_exists: bool,
    server_entry: String,
    server_exists: bool,
    data_dir: String,
    log_path: String,
    spawn_error: String,
    process_exited: Option<String>,
    log_tail: String,
}

/// Strip Windows extended-length UNC prefix (`\\?\`) so Node.js ESM loader,
/// `process.cwd()`, and SQLite paths do not break when launched from Tauri.
fn clean_win_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p.to_path_buf()
}

fn resolve_server_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let res_dir = clean_win_path(&res_dir);
        let candidates = [
            res_dir.join("server.mjs"),
            res_dir.join("dist").join("server.mjs"),
            res_dir.join("_up_").join("dist").join("server.mjs"),
        ];
        for candidate in candidates {
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }
    let cwd_candidate = clean_win_path(&PathBuf::from("dist").join("server.mjs"));
    if cwd_candidate.exists() {
        return Some(cwd_candidate);
    }
    None
}

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(local_data) = app.path().app_local_data_dir() {
        let data_dir = clean_win_path(&local_data).join("data");
        let _ = fs::create_dir_all(&data_dir);
        return data_dir;
    }
    let fallback = PathBuf::from("data");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

fn resolve_node_executable(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let res_dir = clean_win_path(&res_dir);
        let candidates = [
            res_dir.join("node.exe"),
            res_dir.join("runtime").join("node.exe"),
            res_dir.join("_up_").join("src-tauri").join("runtime").join("node.exe"),
            res_dir.join("node"),
        ];
        for candidate in candidates {
            if candidate.exists() {
                return candidate;
            }
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let exe_dir = clean_win_path(exe_dir);
            let sibling = exe_dir.join("node.exe");
            if sibling.exists() {
                return sibling;
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            let candidate = PathBuf::from(program_files).join("nodejs").join("node.exe");
            if candidate.exists() {
                return candidate;
            }
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let candidate = PathBuf::from(local_app_data)
                .join("Programs")
                .join("nodejs")
                .join("node.exe");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    PathBuf::from("node")
}

fn pick_backend_port() -> u16 {
    if let Ok(listener) = TcpListener::bind("127.0.0.1:3000") {
        return listener.local_addr().map(|a| a.port()).unwrap_or(3000);
    }
    if let Ok(listener) = TcpListener::bind("127.0.0.1:0") {
        return listener.local_addr().map(|a| a.port()).unwrap_or(3000);
    }
    3000
}

#[tauri::command]
fn get_backend_info(state: tauri::State<'_, BackendState>) -> BackendDiagnostics {
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let process_exited = match guard.child.as_mut() {
        Some(child) => match child.try_wait() {
            Ok(Some(status)) => Some(format!("exited with status: {}", status)),
            Ok(None) => None,
            Err(err) => Some(format!("status check failed: {}", err)),
        },
        None => Some("not spawned".to_string()),
    };
    let log_tail = fs::read_to_string(&guard.log_path)
        .map(|content| {
            let lines: Vec<&str> = content.lines().collect();
            let start = lines.len().saturating_sub(20);
            lines[start..].join("\n")
        })
        .unwrap_or_default();

    BackendDiagnostics {
        port: guard.port,
        node_exe: guard.node_exe.clone(),
        node_exists: Path::new(&guard.node_exe).exists(),
        server_entry: guard.server_entry.clone(),
        server_exists: Path::new(&guard.server_entry).exists(),
        data_dir: guard.data_dir.clone(),
        log_path: guard.log_path.clone(),
        spawn_error: guard.spawn_error.clone(),
        process_exited,
        log_tail,
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://localhost:")
        || trimmed.starts_with("http://127.0.0.1:")
        || trimmed.starts_with("https://"))
    {
        return Err("Only http://localhost, http://127.0.0.1, or https:// URLs can be opened.".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || matches!(c, '"' | '&' | '|' | '<' | '>' | '^')) {
        return Err("URL contains invalid characters.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", trimmed]).creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map_err(|e| format!("Failed to launch Windows browser: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to launch macOS browser: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to launch browser: {}", e))?;
        return Ok(());
    }
}

fn main() {
    let app = tauri::Builder::default()
        .manage(BackendState(Mutex::new(BackendInner {
            child: None,
            port: 3000,
            node_exe: String::new(),
            server_entry: String::new(),
            data_dir: String::new(),
            log_path: String::new(),
            spawn_error: String::new(),
        })))
        .invoke_handler(tauri::generate_handler![get_backend_info, open_external_url])
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            {
                let handle = app.handle();
                let data_dir = resolve_data_dir(handle);
                let db_path = data_dir.join("timber_erp.db");
                let backup_dir = data_dir.join("backups");
                let log_path = data_dir.join("backend.log");
                let _ = fs::create_dir_all(&backup_dir);

                let port = pick_backend_port();
                let node_exe = resolve_node_executable(handle);
                let server_entry_opt = resolve_server_entry(handle);
                let server_entry_str = server_entry_opt
                    .as_ref()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();

                let mut spawned_child: Option<Child> = None;
                let mut spawn_err = String::new();

                if let Some(server_entry) = server_entry_opt {
                    let mut cmd = Command::new(&node_exe);
                    cmd.arg(&server_entry)
                        .env("NODE_ENV", "production")
                        .env("PORT", port.to_string())
                        .env("HOST", "127.0.0.1")
                        .env("DATA_DIR", &data_dir)
                        .env("DB_PATH", &db_path)
                        .env("BACKUP_DIR", &backup_dir);

                    if let Some(parent) = server_entry.parent() {
                        cmd.current_dir(parent);
                    }

                    if let Ok(out_log) = File::create(&log_path) {
                        if let Ok(err_log) = out_log.try_clone() {
                            cmd.stdout(Stdio::from(out_log));
                            cmd.stderr(Stdio::from(err_log));
                        } else {
                            cmd.stdout(Stdio::null());
                            cmd.stderr(Stdio::null());
                        }
                    } else {
                        cmd.stdout(Stdio::null());
                        cmd.stderr(Stdio::null());
                    }

                    #[cfg(target_os = "windows")]
                    {
                        cmd.creation_flags(CREATE_NO_WINDOW);
                    }

                    match cmd.spawn() {
                        Ok(child) => spawned_child = Some(child),
                        Err(err) => spawn_err = format!("Failed to spawn Node.js ({}): {}", node_exe.display(), err),
                    }
                } else {
                    spawn_err = "Bundled server.mjs not found in Tauri resource directory.".to_string();
                }

                let state = app.state::<BackendState>();
                let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
                guard.child = spawned_child;
                guard.port = port;
                guard.node_exe = node_exe.to_string_lossy().to_string();
                guard.server_entry = server_entry_str;
                guard.data_dir = data_dir.to_string_lossy().to_string();
                guard.log_path = log_path.to_string_lossy().to_string();
                guard.spawn_error = spawn_err;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Timber and Joinery ERP desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<BackendState>();
            let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
}
