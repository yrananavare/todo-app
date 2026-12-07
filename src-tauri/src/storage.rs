#[cfg(test)]
use crate::task::timestamp;
use crate::{
    error::{AppError, Details, WriteOutcome},
    task::{CreateTaskRequest, CreateTaskResponse, Task, validate_id, validate_title},
};
use rusqlite::{Connection, OpenFlags};
#[cfg(test)]
use rusqlite::{OptionalExtension, params};
use std::path::PathBuf;

pub(crate) fn recovery_root(path: &std::path::Path) -> Result<PathBuf, AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("RECOVERY_COPY_FAILED"))?;
    Ok(if parent.file_name().is_some_and(|n| n == "data") {
        parent
            .parent()
            .ok_or_else(|| AppError::new("RECOVERY_COPY_FAILED"))?
    } else {
        parent
    }
    .to_path_buf())
}

/// A fully decoded and validated dataset for the retained connection. It is reused only while the dataset
/// epoch, generation and SQLite's per-connection `data_version` are all unchanged, so an external commit or
/// any dropped connection always falls back to a complete canonical re-read.
pub(crate) struct DatasetCache {
    pub(crate) epoch: String,
    pub(crate) generation: i64,
    pub(crate) data_version: i64,
    pub(crate) data: std::sync::Arc<crate::model::Dataset>,
}

pub struct Storage {
    pub(crate) path: PathBuf,
    connection: Option<Connection>,
    pub(crate) cache: Option<DatasetCache>,
    pub(crate) cursors: std::collections::HashMap<String, crate::query::Cursor>,
    pub(crate) imports: crate::backup::ImportState,
    pub(crate) unresolved_intent: Option<(String, String)>,
    #[cfg(test)]
    pub(crate) snapshot_reads: usize,
    #[cfg(test)]
    pub(crate) dataset_reads: usize,
}

impl Storage {
    pub(crate) fn has_legacy_recovery(&self) -> bool {
        recovery_root(&self.path)
            .ok()
            .and_then(|root| std::fs::read_dir(root.join("backups").join("pre-migration")).ok())
            .is_some_and(|entries| {
                entries.filter_map(Result::ok).any(|e| {
                    e.path().extension().is_some_and(|s| s == "sqlite3")
                        && e.file_type().is_ok_and(|t| t.is_file())
                })
            })
    }
    pub(crate) fn invalidate(&mut self) {
        self.connection = None;
        self.cache = None;
    }
}

impl Storage {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            connection: None,
            cache: None,
            cursors: std::collections::HashMap::new(),
            imports: crate::backup::ImportState::default(),
            unresolved_intent: None,
            #[cfg(test)]
            snapshot_reads: 0,
            #[cfg(test)]
            dataset_reads: 0,
        }
    }

    fn open_connection(&self) -> Result<Connection, AppError> {
        let parent = self
            .path
            .parent()
            .ok_or_else(|| AppError::new("DATABASE_UNAVAILABLE"))?;
        std::fs::create_dir_all(parent).map_err(|_| AppError::new("DATABASE_UNAVAILABLE"))?;
        let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
        if !self
            .path
            .try_exists()
            .map_err(|_| AppError::new("DATABASE_UNAVAILABLE"))?
        {
            flags |= OpenFlags::SQLITE_OPEN_CREATE;
        }
        let conn = Connection::open_with_flags(&self.path, flags).map_err(AppError::sql)?;
        conn.busy_timeout(std::time::Duration::from_millis(3000))
            .map_err(AppError::sql)?;
        crate::database::initialize(&conn)?;
        Ok(conn)
    }

    pub(crate) fn ensure_open(&mut self) -> Result<&mut Connection, AppError> {
        if self.connection.is_none() {
            let conn = self.open_connection()?;
            read_all(&conn)?;
            self.cache = None;
            self.connection = Some(conn);
        }
        self.connection
            .as_mut()
            .ok_or_else(|| AppError::new("INTERNAL_ERROR"))
    }

    pub(crate) fn decorate(&self, mut error: AppError) -> AppError {
        let details = error.details.get_or_insert_with(|| {
            Box::new(Details {
                database_path: None,
                found_schema_version: None,
                supported_schema_version: None,
            })
        });
        details.database_path = Some(self.path.to_string_lossy().into_owned());
        error
    }

    pub fn list(&mut self) -> Result<Vec<Task>, AppError> {
        let result = if let Some(conn) = self.connection.as_ref() {
            read_all(conn)
        } else {
            self.open_connection().and_then(|conn| {
                let tasks = read_all(&conn)?;
                self.cache = None;
                self.connection = Some(conn);
                Ok(tasks)
            })
        };
        if let Err(error) = result {
            self.invalidate();
            return Err(self.decorate(error));
        }
        result
    }

    pub fn create(&mut self, request: CreateTaskRequest) -> Result<CreateTaskResponse, AppError> {
        let id = validate_id(&request.capture_id)?;
        let title = validate_title(&request.title)?;
        let result: Result<CreateTaskResponse, AppError> = (|| {
            let (epoch, _) = crate::database::meta(self.ensure_open()?)?;
            let ack = self
                .create_v2(crate::model::CreateRequest {
                    operation_id: id.clone(),
                    request_epoch: epoch,
                    title,
                })
                .map_err(|mut e| {
                    if e.code == "OPERATION_ID_CONFLICT" {
                        e.code = "CAPTURE_ID_CONFLICT";
                    }
                    e
                })?;
            let task = self
                .list()?
                .into_iter()
                .find(|t| t.id == id)
                .ok_or_else(|| AppError::new("INTERNAL_ERROR"))?;
            Ok(CreateTaskResponse {
                task,
                replayed: ack.replayed,
            })
        })();
        match result {
            Ok(response) => Ok(response),
            Err(mut error) => {
                if error.write_outcome == WriteOutcome::NotApplicable {
                    error.write_outcome = WriteOutcome::NotCommitted;
                }
                // Reopen and validate on every failure; never retain a possibly unsafe connection.
                self.invalidate();
                Err(self.decorate(error))
            }
        }
    }
}

fn decode(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?,
        title: row.get(1)?,
        created_at: row.get(2)?,
        revision: row.get(3)?,
    })
}

fn read_all(conn: &Connection) -> Result<Vec<Task>, AppError> {
    let mut statement = conn
        .prepare("SELECT id, title, created_at, revision FROM tasks ORDER BY sequence DESC")
        .map_err(AppError::sql)?;
    let rows = statement.query_map([], decode).map_err(AppError::sql)?;
    let mut tasks = Vec::new();
    for row in rows {
        let task = row.map_err(AppError::sql)?;
        task.validate()?;
        tasks.push(task);
    }
    Ok(tasks)
}

#[cfg(test)]
fn create_transaction(
    conn: &mut Connection,
    id: &str,
    title: &str,
) -> Result<CreateTaskResponse, AppError> {
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|value| {
        let mut error = AppError::sql(value);
        error.write_outcome = WriteOutcome::NotCommitted;
        error
    })?;
    let operation = (|| {
        let existing = conn
            .query_row(
                "SELECT id, title, created_at, revision FROM tasks WHERE id = ?1",
                [id],
                decode,
            )
            .optional()
            .map_err(AppError::sql)?;
        if let Some(task) = existing {
            task.validate()?;
            if task.title != title {
                return Err(AppError::field("CAPTURE_ID_CONFLICT", "captureId"));
            }
            return Ok(CreateTaskResponse {
                task,
                replayed: true,
            });
        }
        conn.execute(
            "INSERT INTO tasks(id, title, created_at, updated_at, status, importance, revision, work_mode, last_progress_at) VALUES (?1, ?2, ?3, ?3, 'todo', 'none', 1, 'active', ?3)",
            params![id, title, timestamp()],
        )
        .map_err(AppError::sql)?;
        let task = conn
            .query_row(
                "SELECT id, title, created_at, revision FROM tasks WHERE id = ?1",
                [id],
                decode,
            )
            .map_err(AppError::sql)?;
        task.validate()?;
        Ok(CreateTaskResponse {
            task,
            replayed: false,
        })
    })();
    match operation {
        Ok(response) => {
            if let Err(error) = conn.execute_batch("COMMIT") {
                return Err(rollback_error(conn, AppError::sql(error), true));
            }
            Ok(response)
        }
        Err(error) => Err(rollback_error(conn, error, false)),
    }
}

#[cfg(test)]
fn rollback_error(conn: &Connection, mut error: AppError, commit_attempted: bool) -> AppError {
    if conn.is_autocommit() {
        error.write_outcome = if commit_attempted {
            WriteOutcome::Unknown
        } else {
            WriteOutcome::NotCommitted
        };
    } else if conn.execute_batch("ROLLBACK").is_ok() && conn.is_autocommit() {
        error.write_outcome = WriteOutcome::NotCommitted;
    } else {
        error.write_outcome = WriteOutcome::Unknown;
    }
    if error.write_outcome == WriteOutcome::Unknown && error.code == "INTERNAL_ERROR" {
        error.code = "SAVE_UNCONFIRMED";
    }
    error
}

#[cfg(test)]
impl Storage {
    /// Test-only access for fixtures that write behind the product write paths. It discards the cached dataset
    /// first, because only the product write paths keep that cache coherent.
    pub(crate) fn backdoor(&mut self) -> &mut Connection {
        self.cache = None;
        self.ensure_open().expect("test connection")
    }
}

#[cfg(test)]
pub(crate) static VERIFY_CACHE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

/// Test builds prove after every cached commit that the retained dataset equals a fresh canonical read.
#[cfg(test)]
pub(crate) fn verify_cache(store: &mut Storage) {
    if !VERIFY_CACHE.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let Some(cache) = store.cache.as_ref() else {
        return;
    };
    let (epoch, generation, data) = (cache.epoch.clone(), cache.generation, cache.data.clone());
    let conn = store
        .ensure_open()
        .expect("connection for cache verification");
    assert_eq!(
        crate::database::meta(conn).expect("dataset meta"),
        (epoch, generation)
    );
    let fresh = crate::database::read_dataset(conn).expect("fresh read");
    if fresh != *data {
        let first = |name: &str, same: bool| {
            if !same {
                panic!("cached dataset differs from a fresh read in {name}")
            }
        };
        first("projects", fresh.projects == data.projects);
        first("tags", fresh.tags == data.tags);
        if let Some((a, b)) = fresh.tasks.iter().zip(&data.tasks).find(|(a, b)| a != b) {
            panic!("cached task differs from a fresh read:\nfresh {a:#?}\ncached {b:#?}");
        }
        first("task count", fresh.tasks.len() == data.tasks.len());
        if let Some((a, b)) = fresh
            .day_plans
            .iter()
            .zip(&data.day_plans)
            .find(|(a, b)| a != b)
        {
            panic!("cached day plan differs from a fresh read:\nfresh {a:#?}\ncached {b:#?}");
        }
        first(
            "day plan count",
            fresh.day_plans.len() == data.day_plans.len(),
        );
        first("day plans", fresh.day_plans == data.day_plans);
        first(
            "planning settings",
            fresh.planning_settings == data.planning_settings,
        );
        first("review runs", fresh.reviews.runs == data.reviews.runs);
        first("review marks", fresh.reviews.marks == data.reviews.marks);
        panic!("the cached dataset must equal a fresh canonical read after every commit");
    }
}

#[cfg(test)]
mod tests;
