#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;

fn main() {
    // Launch embedded local Express + SQLite backend on port 3000 when running packaged Windows desktop build
    #[cfg(not(debug_assertions))]
    {
        let _ = Command::new("node")
            .arg("dist/server.mjs")
            .env("NODE_ENV", "production")
            .spawn();
    }

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Highland Timber & Joinery ERP desktop application");
}
