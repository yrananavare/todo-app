fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "list_tasks",
            "create_task",
            "create_task_v2",
            "query_tasks",
            "get_task",
            "list_catalog",
            "update_task",
            "set_task_status",
            "set_task_lifecycle",
            "save_project",
            "save_tag",
            "remove_project",
            "remove_tag",
            "export_backup",
            "choose_import_file",
            "preview_import",
            "apply_import",
            "cancel_import",
            "get_operation_status",
            "list_recovery_copies",
            "preview_recovery_copy",
        ]),
    ))
    .expect("Cue build configuration is invalid");
}
