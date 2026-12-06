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

pub type SharedStorage = Arc<Mutex<Storage>>;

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
        error.report_with_timing(
            if write { "create_task" } else { "list_tasks" },
            Some(started.elapsed().as_millis()),
        );
        error
    })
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
        let temp = tempfile::tempdir().unwrap();
        let storage = Storage::new(temp.path().join("data").join("cue.sqlite3"));
        (temp, Arc::new(Mutex::new(storage)))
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
    fn worker_panic_reports_unknown_for_writes_and_poisons_subsequent_calls_safely() {
        let (_temp, storage) = shared_storage();
        let panic_write = tauri::async_runtime::block_on(work(
            storage.clone(),
            true,
            |_storage| -> Result<(), AppError> { panic!("simulated storage panic") },
        ))
        .unwrap_err();
        assert_eq!(panic_write.code, "INTERNAL_ERROR");
        assert_eq!(panic_write.write_outcome, WriteOutcome::Unknown);

        let poisoned_write =
            tauri::async_runtime::block_on(work(storage.clone(), true, |_storage| Ok(())))
                .unwrap_err();
        assert_eq!(poisoned_write.code, "INTERNAL_ERROR");
        assert_eq!(poisoned_write.write_outcome, WriteOutcome::NotCommitted);

        let poisoned_read =
            tauri::async_runtime::block_on(work(storage, false, |_storage| Ok(()))).unwrap_err();
        assert_eq!(poisoned_read.code, "INTERNAL_ERROR");
        assert_eq!(poisoned_read.write_outcome, WriteOutcome::NotApplicable);
    }
}
