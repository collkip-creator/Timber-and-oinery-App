#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, File};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct BackendProcess(Mutex<Option<Child>>);

fn resolve_server_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("server.mjs");
        if candidate.exists() {
            return Some(candidate);
        }
        let nested = res_dir.join("dist").join("server.mjs");
        if nested.exists() {
            return Some(nested);
        }
        let up_nested = res_dir.join("_up_").join("dist").join("server.mjs");
        if up_nested.exists() {
            return Some(up_nested);
        }
    }
    let cwd_candidate = PathBuf::from("dist").join("server.mjs");
    if cwd_candidate.exists() {
        return Some(cwd_candidate);
    }
    None
}

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(local_data) = app.path().app_local_data_dir() {
        let data_dir = local_data.join("data");
        let _ = fs::create_dir_all(&data_dir);
        return data_dir;
    }
    let fallback = PathBuf::from("data");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

fn resolve_node_executable(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("node.exe");
        if bundled.exists() {
            return bundled;
        }
        let bundled_runtime = res_dir.join("runtime").join("node.exe");
        if bundled_runtime.exists() {
            return bundled_runtime;
        }
        let bundled_bin = res_dir.join("node");
        if bundled_bin.exists() {
            return bundled_bin;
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

fn main() {
    let app = tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            {
                let handle = app.handle();
                if let Some(server_entry) = resolve_server_entry(handle) {
                    let data_dir = resolve_data_dir(handle);
                    let db_path = data_dir.join("timber_erp.db");
                    let backup_dir = data_dir.join("backups");
                    let log_path = data_dir.join("backend.log");
                    let _ = fs::create_dir_all(&backup_dir);

                    let node_exe = resolve_node_executable(handle);
                    let mut cmd = Command::new(&node_exe);
                    cmd.arg(&server_entry)
                        .env("NODE_ENV", "production")
                        .env("PORT", "3000")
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

                    // Spawn asynchronously without blocking the Win32 UI thread;
                    // the frontend polls /api/auth/status until ready.
                    if let Ok(child) = cmd.spawn() {
                        let state = app.state::<BackendProcess>();
                        if let Ok(mut guard) = state.0.lock() {
                            *guard = Some(child);
                        };
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Timber and Joinery ERP desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<BackendProcess>();
            if let Ok(mut guard) = state.0.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            };
        }
    });
}
