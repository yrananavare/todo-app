use crate::{
    error::{AppError, WriteOutcome},
    storage::Storage,
    task::{CreateTaskRequest, CreateTaskResponse, ListTasksResponse},
};
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{State, WebviewWindow};

pub struct StorageGate {
    storage: Mutex<Storage>,
    queue: Arc<tokio::sync::Semaphore>,
}
impl StorageGate {
    pub fn new(storage: Storage) -> Self {
        Self {
            storage: Mutex::new(storage),
            queue: Arc::new(tokio::sync::Semaphore::new(1)),
        }
    }
}
pub type SharedStorage = Arc<StorageGate>;

fn authorize_label(label: &str, command: &'static str, write: bool) -> Result<(), AppError> {
    if label != "main" {
        let mut error = AppError::new("INTERNAL_ERROR");
        if write {
            error.write_outcome = WriteOutcome::NotCommitted;
        }
        error.report(command);
        return Err(error);
    }
    Ok(())
}

fn authorize(window: &WebviewWindow, command: &'static str, write: bool) -> Result<(), AppError> {
    authorize_label(window.label(), command, write)
}

fn is_storage_error(code: &str) -> bool {
    matches!(
        code,
        "DATABASE_UNAVAILABLE"
            | "DATABASE_BUSY"
            | "DATABASE_READ_ONLY"
            | "DISK_FULL"
            | "SCHEMA_TOO_NEW"
            | "SCHEMA_UNRECOGNIZED"
            | "DATABASE_CORRUPT"
            | "DATABASE_INVALID_DATA"
            | "MIGRATION_FAILED"
            | "RECOVERY_COPY_FAILED"
            | "REVISION_EXHAUSTED"
            | "ORDER_EXHAUSTED"
            | "GENERATION_EXHAUSTED"
    )
}

async fn work<T: Send + 'static>(
    storage: SharedStorage,
    command: &'static str,
    write: bool,
    operation: impl FnOnce(&mut Storage) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let started = Instant::now();
    let permit = tokio::time::timeout(
        std::time::Duration::from_millis(3000),
        storage.queue.clone().acquire_owned(),
    )
    .await
    .map_err(|_| {
        let mut e = AppError::new("DATABASE_BUSY");
        if write {
            e.write_outcome = WriteOutcome::NotCommitted;
        }
        e
    })?
    .map_err(|_| AppError::new("INTERNAL_ERROR"))?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let deadline = Instant::now() + std::time::Duration::from_millis(3000);
        let mut storage = loop {
            match storage.storage.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                    let mut recovered = poisoned.into_inner();
                    recovered.invalidate();
                    storage.storage.clear_poison();
                    break recovered;
                }
                Err(std::sync::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        return Err(AppError::new("DATABASE_BUSY"));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
        };
        let result = operation(&mut storage);
        match result {
            Ok(value) => Ok(value),
            Err(error) => {
                storage.invalidate();
                Err(if is_storage_error(error.code) {
                    storage.decorate(error)
                } else {
                    error
                })
            }
        }
    })
    .await;
    let result = match result {
        Ok(result) => result,
        Err(_) => {
            let mut error = AppError::new("INTERNAL_ERROR");
            if write {
                error.write_outcome = WriteOutcome::Unknown;
            }
            Err(error)
        }
    };
    result.map_err(|mut error| {
        if write && error.write_outcome == WriteOutcome::NotApplicable {
            error.write_outcome = WriteOutcome::NotCommitted;
        }
        error.report_with_timing(command, Some(started.elapsed().as_millis()));
        error
    })
}

use crate::{
    backup::*,
    model::*,
    query::{BrowseRequest, BrowseResponse, Page, QueryRequest},
};
#[tauri::command]
pub async fn browse_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: BrowseRequest,
) -> Result<BrowseResponse, AppError> {
    authorize(&window, "browse_tasks", false)?;
    work(state.inner().clone(), "browse_tasks", false, move |s| {
        s.browse(request)
    })
    .await
}
#[tauri::command]
pub async fn create_task_v2(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: CreateRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "create_task_v2", true)?;
    work(state.inner().clone(), "create_task_v2", true, move |s| {
        s.create_v2(request)
    })
    .await
}
#[tauri::command]
pub async fn query_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: QueryRequest,
) -> Result<Page, AppError> {
    authorize(&window, "query_tasks", false)?;
    work(state.inner().clone(), "query_tasks", false, move |s| {
        s.query(request)
    })
    .await
}
#[tauri::command]
pub async fn get_task(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: IdRequest,
) -> Result<DetailResponse, AppError> {
    authorize(&window, "get_task", false)?;
    work(state.inner().clone(), "get_task", false, move |s| {
        s.detail(request.id)
    })
    .await
}
#[tauri::command]
pub async fn list_catalog(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<CatalogResponse, AppError> {
    authorize(&window, "list_catalog", false)?;
    let _ = request;
    work(state.inner().clone(), "list_catalog", false, move |s| {
        s.catalog()
    })
    .await
}
#[tauri::command]
pub async fn update_task(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: serde_json::Value,
) -> Result<MutationAck, AppError> {
    authorize(&window, "update_task", true)?;
    work(state.inner().clone(), "update_task", true, move |s| {
        s.update_wire(request)
    })
    .await
}
#[tauri::command]
pub async fn get_day_plan(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::DateRequest,
) -> Result<crate::planning::PlanningSnapshot, AppError> {
    authorize(&window, "get_day_plan", false)?;
    work(state.inner().clone(), "get_day_plan", false, move |s| {
        s.get_day_plan(request)
    })
    .await
}
#[tauri::command]
pub async fn preview_day_plan(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::PreviewPlanRequest,
) -> Result<crate::planning::DraftPreview, AppError> {
    authorize(&window, "preview_day_plan", false)?;
    work(state.inner().clone(), "preview_day_plan", false, move |s| {
        s.preview_day_plan(request)
    })
    .await
}
#[tauri::command]
pub async fn get_planning_overview(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::OverviewRequest,
) -> Result<crate::planning::Overview, AppError> {
    authorize(&window, "get_planning_overview", false)?;
    work(
        state.inner().clone(),
        "get_planning_overview",
        false,
        move |s| s.planning_overview(request),
    )
    .await
}
#[tauri::command]
pub async fn save_day_plan(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::SavePlanRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "save_day_plan", true)?;
    work(state.inner().clone(), "save_day_plan", true, move |s| {
        s.save_day_plan(request)
    })
    .await
}
#[tauri::command]
pub async fn set_task_work_mode(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::WorkModeRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "set_task_work_mode", true)?;
    work(
        state.inner().clone(),
        "set_task_work_mode",
        true,
        move |s| s.set_work_mode(request),
    )
    .await
}
#[tauri::command]
pub async fn mark_task_progress(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::ProgressRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "mark_task_progress", true)?;
    work(
        state.inner().clone(),
        "mark_task_progress",
        true,
        move |s| s.progress(request),
    )
    .await
}
#[tauri::command]
pub async fn save_planning_settings(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::planning::SettingsRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "save_planning_settings", true)?;
    work(
        state.inner().clone(),
        "save_planning_settings",
        true,
        move |s| s.save_settings(request),
    )
    .await
}
#[tauri::command]
pub async fn start_review(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::review::StartRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "start_review", true)?;
    work(state.inner().clone(), "start_review", true, move |s| {
        s.start_review(request)
    })
    .await
}
#[tauri::command]
pub async fn get_review(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::review::ReviewRequest,
) -> Result<crate::review::ReviewPage, AppError> {
    authorize(&window, "get_review", false)?;
    work(state.inner().clone(), "get_review", false, move |s| {
        s.get_review(request)
    })
    .await
}
#[tauri::command]
pub async fn advance_review(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::review::AdvanceRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "advance_review", true)?;
    work(state.inner().clone(), "advance_review", true, move |s| {
        s.advance_review(request)
    })
    .await
}
#[tauri::command]
pub async fn apply_review_action(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::review::ActionRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "apply_review_action", true)?;
    work(
        state.inner().clone(),
        "apply_review_action",
        true,
        move |s| s.review_action(request),
    )
    .await
}
#[tauri::command]
pub async fn finish_review(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: crate::review::FinishRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "finish_review", true)?;
    work(state.inner().clone(), "finish_review", true, move |s| {
        s.finish_review(request)
    })
    .await
}
#[tauri::command]
pub async fn set_task_status(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: StatusRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "set_task_status", true)?;
    work(state.inner().clone(), "set_task_status", true, move |s| {
        s.set_status(request)
    })
    .await
}
#[tauri::command]
pub async fn set_task_lifecycle(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: LifecycleRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "set_task_lifecycle", true)?;
    work(
        state.inner().clone(),
        "set_task_lifecycle",
        true,
        move |s| s.lifecycle(request),
    )
    .await
}
#[tauri::command]
pub async fn save_project(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: SaveEntityRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "save_project", true)?;
    work(state.inner().clone(), "save_project", true, move |s| {
        s.save_entity(request, false)
    })
    .await
}
#[tauri::command]
pub async fn save_tag(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: SaveEntityRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "save_tag", true)?;
    work(state.inner().clone(), "save_tag", true, move |s| {
        s.save_entity(request, true)
    })
    .await
}
#[tauri::command]
pub async fn remove_project(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: RemoveEntityRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "remove_project", true)?;
    work(state.inner().clone(), "remove_project", true, move |s| {
        s.remove_entity(request, false)
    })
    .await
}
#[tauri::command]
pub async fn remove_tag(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: RemoveEntityRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "remove_tag", true)?;
    work(state.inner().clone(), "remove_tag", true, move |s| {
        s.remove_entity(request, true)
    })
    .await
}
#[tauri::command]
pub async fn export_backup(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<ExportResult, AppError> {
    authorize(&window, "export_backup", false)?;
    let _ = request;
    work(state.inner().clone(), "export_backup", false, move |s| {
        s.export_file()
    })
    .await
}
#[tauri::command]
pub async fn choose_import_file(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<SelectionResult, AppError> {
    authorize(&window, "choose_import_file", false)?;
    let _ = request;
    work(
        state.inner().clone(),
        "choose_import_file",
        false,
        move |s| s.choose_file(),
    )
    .await
}
#[tauri::command]
pub async fn preview_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: PreviewRequest,
) -> Result<ImportPreview, AppError> {
    authorize(&window, "preview_import", false)?;
    work(state.inner().clone(), "preview_import", false, move |s| {
        s.preview(request)
    })
    .await
}
#[tauri::command]
pub async fn apply_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: ApplyRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, "apply_import", true)?;
    work(state.inner().clone(), "apply_import", true, move |s| {
        s.apply(request)
    })
    .await
}
#[tauri::command]
pub async fn cancel_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: TokenRequest,
) -> Result<CancelResult, AppError> {
    authorize(&window, "cancel_import", false)?;
    work(state.inner().clone(), "cancel_import", false, move |s| {
        Ok(s.cancel(request))
    })
    .await
}
#[tauri::command]
pub async fn get_operation_status(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: OperationRequest,
) -> Result<OperationStatus, AppError> {
    authorize(&window, "get_operation_status", false)?;
    work(
        state.inner().clone(),
        "get_operation_status",
        false,
        move |s| s.operation_status(request),
    )
    .await
}
#[tauri::command]
pub async fn list_recovery_copies(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<RecoveryResponse, AppError> {
    authorize(&window, "list_recovery_copies", false)?;
    let _ = request;
    work(
        state.inner().clone(),
        "list_recovery_copies",
        false,
        move |s| s.recoveries(),
    )
    .await
}
#[tauri::command]
pub async fn preview_recovery_copy(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: IdRequest,
) -> Result<SelectionResult, AppError> {
    authorize(&window, "preview_recovery_copy", false)?;
    work(
        state.inner().clone(),
        "preview_recovery_copy",
        false,
        move |s| s.select_recovery(request.id),
    )
    .await
}

#[tauri::command]
pub async fn list_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
) -> Result<ListTasksResponse, AppError> {
    authorize(&window, "list_tasks", false)?;
    work(state.inner().clone(), "list_tasks", false, |storage| {
        storage.list().map(|tasks| ListTasksResponse { tasks })
    })
    .await
}

#[tauri::command]
pub async fn create_task(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: CreateTaskRequest,
) -> Result<CreateTaskResponse, AppError> {
    authorize(&window, "create_task", true)?;
    work(state.inner().clone(), "create_task", true, move |storage| {
        storage.create(request)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared_storage() -> (tempfile::TempDir, SharedStorage) {
        let temp = tempfile::tempdir_in(".").unwrap();
        let storage = Storage::new(temp.path().join("data").join("cue.sqlite3"));
        (temp, Arc::new(StorageGate::new(storage)))
    }

    #[test]
    fn non_main_window_labels_are_rejected_with_operation_outcome() {
        assert!(authorize_label("main", "list_tasks", false).is_ok());
        assert!(authorize_label("main", "create_task", true).is_ok());
        let read_err = authorize_label("secondary", "browse_tasks", false).unwrap_err();
        assert_eq!(read_err.code, "INTERNAL_ERROR");
        assert_eq!(read_err.write_outcome, WriteOutcome::NotApplicable);
        let write_err = authorize_label("secondary", "update_task", true).unwrap_err();
        assert_eq!(write_err.code, "INTERNAL_ERROR");
        assert_eq!(write_err.write_outcome, WriteOutcome::NotCommitted);
    }

    #[test]
    fn worker_panic_reopens_safely_and_freezes_mutations_until_matching_status() {
        let (_temp, storage) = shared_storage();
        let epoch =
            tauri::async_runtime::block_on(work(storage.clone(), "list_catalog", false, |s| {
                s.catalog()
            }))
            .unwrap()
            .epoch;
        let id = uuid::Uuid::new_v4().to_string();
        let pending = CreateRequest {
            operation_id: id.clone(),
            request_epoch: epoch.clone(),
            title: "uncertain".into(),
        };
        let panic_write = tauri::async_runtime::block_on(work(
            storage.clone(),
            "create_task_v2",
            true,
            move |s| {
                crate::domain::mutate(
                    s,
                    "create_task",
                    &pending.request_epoch,
                    &pending.operation_id,
                    &pending,
                    |_, _, _| -> Result<Effect, AppError> { panic!("simulated storage panic") },
                )
            },
        ))
        .unwrap_err();
        assert_eq!(panic_write.code, "INTERNAL_ERROR");
        assert_eq!(panic_write.write_outcome, WriteOutcome::Unknown);

        let next = CreateRequest {
            operation_id: uuid::Uuid::new_v4().to_string(),
            request_epoch: epoch.clone(),
            title: "after reconciliation".into(),
        };
        let request = next.clone();
        let poisoned_write = tauri::async_runtime::block_on(work(
            storage.clone(),
            "create_task_v2",
            true,
            move |s| s.create_v2(request),
        ))
        .unwrap_err();
        assert_eq!(poisoned_write.code, "CHANGE_UNCONFIRMED");
        assert_eq!(poisoned_write.write_outcome, WriteOutcome::NotCommitted);

        assert!(
            tauri::async_runtime::block_on(
                work(storage.clone(), "list_catalog", false, |s| s.catalog())
            )
            .unwrap()
            .projects
            .is_empty()
        );
        let status = tauri::async_runtime::block_on(work(
            storage.clone(),
            "get_operation_status",
            false,
            move |s| {
                s.operation_status(OperationRequest {
                    request_epoch: epoch,
                    operation_id: id,
                })
            },
        ))
        .unwrap();
        assert!(matches!(status, OperationStatus::NotFound { .. }));
        assert!(
            tauri::async_runtime::block_on(work(storage, "create_task_v2", true, move |s| {
                s.create_v2(next)
            }))
            .is_ok()
        );
    }

    #[test]
    fn m2_storage_errors_include_database_path_for_on_device_recovery() {
        let (temp, storage) = shared_storage();
        let path = temp.path().join("data").join("cue.sqlite3");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"not a sqlite file").unwrap();
        let err =
            tauri::async_runtime::block_on(work(storage, "browse_tasks", false, |s| s.catalog()))
                .unwrap_err();
        assert_eq!(err.code, "DATABASE_CORRUPT");
        assert_eq!(
            err.details
                .as_ref()
                .and_then(|d| d.database_path.as_deref()),
            Some(path.to_string_lossy().as_ref())
        );
        assert!(
            !err.format_diagnostic("browse_tasks", Some(1))
                .contains("cue.sqlite3")
        );
    }
}
