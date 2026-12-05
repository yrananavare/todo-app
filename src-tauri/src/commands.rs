use crate::{
    error::{AppError, WriteOutcome},
    storage::Storage,
    task::{CreateTaskRequest, CreateTaskResponse, ListTasksResponse},
};
use std::sync::{Arc, Mutex};
use tauri::{State, WebviewWindow};

pub type SharedStorage = Arc<Mutex<Storage>>;

fn authorize(window: &WebviewWindow) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::new("INTERNAL_ERROR"));
    }
    Ok(())
}

async fn work<T: Send + 'static>(
    storage: SharedStorage,
    write: bool,
    operation: impl FnOnce(&mut Storage) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut storage = storage
            .lock()
            .map_err(|_| AppError::new("INTERNAL_ERROR"))?;
        operation(&mut storage)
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
        error.report(if write { "create_task" } else { "list_tasks" });
        error
    })
}

#[tauri::command]
pub async fn list_tasks(
    window: WebviewWindow,
    state: State<'_, SharedStorage>,
) -> Result<ListTasksResponse, AppError> {
    authorize(&window)?;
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
    authorize(&window)?;
    work(state.inner().clone(), true, move |storage| {
        storage.create(request)
    })
    .await
}
