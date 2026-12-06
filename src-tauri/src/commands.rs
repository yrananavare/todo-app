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

fn authorize_label(label: &str, write: bool) -> Result<(), AppError> {
    if label != "main" {
        let mut error = AppError::new("INTERNAL_ERROR");
        if write {
            error.write_outcome = WriteOutcome::NotCommitted;
        }
        error.report(if write { "create_task" } else { "list_tasks" });
        return Err(error);
    }
    Ok(())
}

fn authorize(window: &WebviewWindow, write: bool) -> Result<(), AppError> {
    authorize_label(window.label(), write)
}

async fn work<T: Send + 'static>(
    storage: SharedStorage,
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
        if result.is_err() {
            storage.invalidate();
        }
        result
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
        error.report_with_timing(
            if write { "create_task" } else { "list_tasks" },
            Some(started.elapsed().as_millis()),
        );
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
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| s.browse(request)).await
}
#[tauri::command]
pub async fn create_task_v2(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: CreateRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| s.create_v2(request)).await
}
#[tauri::command]
pub async fn query_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: QueryRequest,
) -> Result<Page, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| s.query(request)).await
}
#[tauri::command]
pub async fn get_task(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: IdRequest,
) -> Result<DetailResponse, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| s.detail(request.id)).await
}
#[tauri::command]
pub async fn list_catalog(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<CatalogResponse, AppError> {
    authorize(&window, false)?;
    let _ = request;
    work(state.inner().clone(), false, move |s| s.catalog()).await
}
#[tauri::command]
pub async fn update_task(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: UpdateRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| s.update(request)).await
}
#[tauri::command]
pub async fn set_task_status(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: StatusRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| s.set_status(request)).await
}
#[tauri::command]
pub async fn set_task_lifecycle(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: LifecycleRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| s.lifecycle(request)).await
}
#[tauri::command]
pub async fn save_project(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: SaveEntityRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| {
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
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| {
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
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| {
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
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| {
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
    authorize(&window, false)?;
    let _ = request;
    work(state.inner().clone(), false, move |s| s.export_file()).await
}
#[tauri::command]
pub async fn choose_import_file(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<SelectionResult, AppError> {
    authorize(&window, false)?;
    let _ = request;
    work(state.inner().clone(), false, move |s| s.choose_file()).await
}
#[tauri::command]
pub async fn preview_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: PreviewRequest,
) -> Result<ImportPreview, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| s.preview(request)).await
}
#[tauri::command]
pub async fn apply_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: ApplyRequest,
) -> Result<MutationAck, AppError> {
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |s| s.apply(request)).await
}
#[tauri::command]
pub async fn cancel_import(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: TokenRequest,
) -> Result<CancelResult, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| Ok(s.cancel(request))).await
}
#[tauri::command]
pub async fn get_operation_status(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: OperationRequest,
) -> Result<OperationStatus, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| {
        s.operation_status(request)
    })
    .await
}
#[tauri::command]
pub async fn list_recovery_copies(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: EmptyRequest,
) -> Result<RecoveryResponse, AppError> {
    authorize(&window, false)?;
    let _ = request;
    work(state.inner().clone(), false, move |s| s.recoveries()).await
}
#[tauri::command]
pub async fn preview_recovery_copy(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
    request: IdRequest,
) -> Result<SelectionResult, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, move |s| {
        s.select_recovery(request.id)
    })
    .await
}

#[tauri::command]
pub async fn list_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
) -> Result<ListTasksResponse, AppError> {
    authorize(&window, false)?;
    work(state.inner().clone(), false, |storage| {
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
    authorize(&window, true)?;
    work(state.inner().clone(), true, move |storage| {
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
        assert!(authorize_label("main", false).is_ok());
        assert!(authorize_label("main", true).is_ok());
        let read_err = authorize_label("secondary", false).unwrap_err();
        assert_eq!(read_err.code, "INTERNAL_ERROR");
        assert_eq!(read_err.write_outcome, WriteOutcome::NotApplicable);
        let write_err = authorize_label("secondary", true).unwrap_err();
        assert_eq!(write_err.code, "INTERNAL_ERROR");
        assert_eq!(write_err.write_outcome, WriteOutcome::NotCommitted);
    }

    #[test]
    fn worker_panic_reopens_safely_and_freezes_mutations_until_matching_status() {
        let (_temp, storage) = shared_storage();
        let epoch = tauri::async_runtime::block_on(work(storage.clone(), false, |s| s.catalog()))
            .unwrap()
            .epoch;
        let id = uuid::Uuid::new_v4().to_string();
        let pending = CreateRequest {
            operation_id: id.clone(),
            request_epoch: epoch.clone(),
            title: "uncertain".into(),
        };
        let panic_write = tauri::async_runtime::block_on(work(storage.clone(), true, move |s| {
            crate::domain::mutate(
                s,
                "create_task",
                &pending.request_epoch,
                &pending.operation_id,
                &pending,
                |_, _, _| -> Result<Effect, AppError> { panic!("simulated storage panic") },
            )
        }))
        .unwrap_err();
        assert_eq!(panic_write.code, "INTERNAL_ERROR");
        assert_eq!(panic_write.write_outcome, WriteOutcome::Unknown);

        let next = CreateRequest {
            operation_id: uuid::Uuid::new_v4().to_string(),
            request_epoch: epoch.clone(),
            title: "after reconciliation".into(),
        };
        let request = next.clone();
        let poisoned_write =
            tauri::async_runtime::block_on(work(storage.clone(), true, move |s| {
                s.create_v2(request)
            }))
            .unwrap_err();
        assert_eq!(poisoned_write.code, "CHANGE_UNCONFIRMED");
        assert_eq!(poisoned_write.write_outcome, WriteOutcome::NotCommitted);

        assert!(
            tauri::async_runtime::block_on(work(storage.clone(), false, |s| s.catalog()))
                .unwrap()
                .projects
                .is_empty()
        );
        let status = tauri::async_runtime::block_on(work(storage.clone(), false, move |s| {
            s.operation_status(OperationRequest {
                request_epoch: epoch,
                operation_id: id,
            })
        }))
        .unwrap();
        assert!(matches!(status, OperationStatus::NotFound { .. }));
        assert!(
            tauri::async_runtime::block_on(work(storage, true, move |s| s.create_v2(next))).is_ok()
        );
    }
}
