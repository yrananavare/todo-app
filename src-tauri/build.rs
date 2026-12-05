fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["list_tasks", "create_task"])),
    )
    .expect("Cue build configuration is invalid");
}
