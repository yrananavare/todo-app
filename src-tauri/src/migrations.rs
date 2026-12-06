#[cfg(test)]
use crate::error::{AppError, Details};
#[cfg(test)]
use rusqlite::Connection;

pub const SCHEMA: &str = "CREATE TABLE tasks (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 240),
    created_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
) STRICT";

#[cfg(test)]
pub fn initialize(conn: &Connection) -> Result<(), AppError> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    if version > 1 {
        let mut error = AppError::new("SCHEMA_TOO_NEW");
        error.details = Some(Box::new(Details {
            database_path: None,
            found_schema_version: Some(version),
            supported_schema_version: Some(1),
        }));
        return Err(error);
    }
    if version == 0 {
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
                [],
                |row| row.get(0),
            )
            .map_err(AppError::sql)?;
        if count != 0 {
            return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
        }
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(AppError::sql)?;
        let result = conn.execute_batch(&format!("{SCHEMA}; PRAGMA user_version = 1; COMMIT"));
        if let Err(error) = result {
            if !conn.is_autocommit() && conn.execute_batch("ROLLBACK").is_err() {
                return Err(AppError::new("MIGRATION_FAILED"));
            }
            let mapped = AppError::sql(error);
            return Err(
                if mapped.code == "DATABASE_INVALID_DATA" || mapped.code == "INTERNAL_ERROR" {
                    AppError::new("MIGRATION_FAILED")
                } else {
                    mapped
                },
            );
        }
    } else if version != 1 {
        return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
    }
    // Compare the schema we own, including constraints and STRICT, not just column names.
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name = 'tasks' AND type = 'table'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| AppError::new("SCHEMA_UNRECOGNIZED"))?;
    let compact = |value: &str| value.split_whitespace().collect::<String>().to_lowercase();
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
            [],
            |row| row.get(0),
        )
        .map_err(AppError::sql)?;
    if count != 1 || compact(&sql) != compact(SCHEMA) {
        return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
    }
    let integrity: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    if integrity != "ok" {
        return Err(AppError::new("DATABASE_CORRUPT"));
    }
    conn.execute_batch(
        "PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;
         PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;",
    )
    .map_err(AppError::sql)?;
    let foreign_keys: i64 = conn
        .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    let journal: String = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    let synchronous: i64 = conn
        .query_row("PRAGMA synchronous", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    let busy: i64 = conn
        .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
        .map_err(AppError::sql)?;
    if foreign_keys != 1 || journal != "delete" || synchronous != 2 || busy != 3000 {
        return Err(AppError::new("DATABASE_UNAVAILABLE"));
    }
    Ok(())
}
