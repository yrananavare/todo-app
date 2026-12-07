mod backup;
mod commands;
mod database;
mod domain;
mod error;
mod legacy;
#[cfg(test)]
mod m3_tests;
mod migrations;
mod model;
mod planning;
mod portability;
mod query;
mod review;
mod storage;
mod task;

use std::sync::Arc;
use tauri::Manager;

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
            error::set_diagnostic_log_path(root.join("logs").join("diagnostics.log"));
            app.manage(Arc::new(commands::StorageGate::new(storage::Storage::new(
                root.join("data").join("cue.sqlite3"),
            ))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_tasks,
            commands::create_task,
            commands::create_task_v2,
            commands::query_tasks,
            commands::browse_tasks,
            commands::get_task,
            commands::list_catalog,
            commands::update_task,
            commands::set_task_status,
            commands::set_task_lifecycle,
            commands::save_project,
            commands::save_tag,
            commands::remove_project,
            commands::remove_tag,
            commands::export_backup,
            commands::choose_import_file,
            commands::preview_import,
            commands::apply_import,
            commands::cancel_import,
            commands::get_operation_status,
            commands::list_recovery_copies,
            commands::preview_recovery_copy,
            commands::preview_day_plan,
            commands::get_day_plan,
            commands::get_planning_overview,
            commands::save_day_plan,
            commands::set_task_work_mode,
            commands::mark_task_progress,
            commands::save_planning_settings,
            commands::start_review,
            commands::get_review,
            commands::advance_review,
            commands::apply_review_action,
            commands::finish_review
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|_| {
            error::AppError::new("INTERNAL_ERROR").report("application_startup");
            std::process::exit(1);
        });
}
