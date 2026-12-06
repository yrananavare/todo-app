use crate::{
    error::{AppError, Details, WriteOutcome},
    migrations,
    task::{CreateTaskRequest, CreateTaskResponse, Task, timestamp, validate_id, validate_title},
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::path::PathBuf;

pub struct Storage {
    path: PathBuf,
    connection: Option<Connection>,
}

impl Storage {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            connection: None,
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
        migrations::initialize(&conn)?;
        Ok(conn)
    }

    fn ensure_open(&mut self) -> Result<&mut Connection, AppError> {
        if self.connection.is_none() {
            let conn = self.open_connection()?;
            read_all(&conn)?;
            self.connection = Some(conn);
        }
        self.connection
            .as_mut()
            .ok_or_else(|| AppError::new("INTERNAL_ERROR"))
    }

    fn decorate(&self, mut error: AppError) -> AppError {
        let details = error.details.get_or_insert(Details {
            database_path: None,
            found_schema_version: None,
            supported_schema_version: None,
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
                self.connection = Some(conn);
                Ok(tasks)
            })
        };
        if let Err(error) = result {
            self.connection = None;
            return Err(self.decorate(error));
        }
        result
    }

    pub fn create(&mut self, request: CreateTaskRequest) -> Result<CreateTaskResponse, AppError> {
        let id = validate_id(&request.capture_id)?;
        let title = validate_title(&request.title)?;
        let result = self
            .ensure_open()
            .and_then(|conn| create_transaction(conn, &id, &title));
        match result {
            Ok(response) => Ok(response),
            Err(mut error) => {
                if error.write_outcome == WriteOutcome::NotApplicable {
                    error.write_outcome = WriteOutcome::NotCommitted;
                }
                // Reopen and validate on every failure; never retain a possibly unsafe connection.
                self.connection = None;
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
            "INSERT INTO tasks(id, title, created_at, revision) VALUES (?1, ?2, ?3, 1)",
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
mod tests;
