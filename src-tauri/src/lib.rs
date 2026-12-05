mod commands;
mod error;
mod migrations;
mod storage;
mod task;

use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                for result in [window.unminimize(), window.show(), window.set_focus()] {
                    if result.is_err() {
                        error::AppError::new("INTERNAL_ERROR").report("focus_existing_window");
                    }
                }
            } else {
                error::AppError::new("INTERNAL_ERROR").report("find_existing_window");
            }
        }))
        .setup(|app| {
            let root = app.path().app_local_data_dir()?;
            app.manage(Arc::new(Mutex::new(storage::Storage::new(
                root.join("data").join("cue.sqlite3"),
            ))));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.emit("cue-close-requested", ()).is_err() {
                    error::AppError::new("INTERNAL_ERROR").report("close_request");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_tasks,
            commands::create_task
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|_| {
            error::AppError::new("INTERNAL_ERROR").report("application_startup");
            std::process::exit(1);
        });
}
