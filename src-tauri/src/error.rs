use chrono::{SecondsFormat, Utc};
use serde::Serialize;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use uuid::Uuid;

const MAX_LOG_BYTES: u64 = 256 * 1024;
static DIAGNOSTIC_LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static DIAGNOSTIC_LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn set_diagnostic_log_path(path: PathBuf) {
    let _ = DIAGNOSTIC_LOG_PATH.set(path);
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub database_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_schema_version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported_schema_version: Option<i64>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum WriteOutcome {
    NotApplicable,
    NotCommitted,
    Unknown,
}

impl WriteOutcome {
    fn as_str(&self) -> &'static str {
        match self {
            Self::NotApplicable => "notApplicable",
            Self::NotCommitted => "notCommitted",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: &'static str,
    pub diagnostic_id: String,
    pub write_outcome: WriteOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub json_pointer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub additional_issues: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Box<Details>>,
}

impl AppError {
    pub fn new(code: &'static str) -> Self {
        Self {
            code,
            diagnostic_id: Uuid::new_v4().to_string(),
            write_outcome: WriteOutcome::NotApplicable,
            field: None,
            json_pointer: None,
            additional_issues: None,
            details: None,
        }
    }

    pub fn field(code: &'static str, field: &'static str) -> Self {
        let mut error = Self::new(code);
        error.field = Some(field);
        error.write_outcome = WriteOutcome::NotCommitted;
        error
    }

    pub fn pointer(code: &'static str, pointer: String) -> Self {
        let mut error = Self::new(code);
        error.json_pointer = Some(pointer);
        error
    }

    pub fn sql(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        let code = match &error {
            rusqlite::Error::FromSqlConversionFailure(..)
            | rusqlite::Error::InvalidColumnType(..)
            | rusqlite::Error::InvalidColumnName(..)
            | rusqlite::Error::InvalidColumnIndex(..) => "DATABASE_INVALID_DATA",
            _ => match error.sqlite_error_code() {
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => "DATABASE_BUSY",
                Some(ErrorCode::ReadOnly) => "DATABASE_READ_ONLY",
                Some(ErrorCode::DiskFull) => "DISK_FULL",
                Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => "DATABASE_CORRUPT",
                Some(
                    ErrorCode::CannotOpen
                    | ErrorCode::PermissionDenied
                    | ErrorCode::SystemIoFailure,
                ) => "DATABASE_UNAVAILABLE",
                Some(ErrorCode::ConstraintViolation | ErrorCode::TypeMismatch) => {
                    "DATABASE_INVALID_DATA"
                }
                _ => "INTERNAL_ERROR",
            },
        };
        Self::new(code)
    }

    pub fn format_diagnostic(&self, operation: &str, duration_ms: Option<u128>) -> String {
        let timestamp = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
        let mut line = format!(
            "Cue timestamp={timestamp} operation={operation} code={} writeOutcome={} diagnosticId={}",
            self.code,
            self.write_outcome.as_str(),
            self.diagnostic_id
        );
        if let Some(details) = &self.details {
            if let Some(found) = details.found_schema_version {
                line.push_str(&format!(" foundSchemaVersion={found}"));
            }
            if let Some(supported) = details.supported_schema_version {
                line.push_str(&format!(" supportedSchemaVersion={supported}"));
            }
        }
        if let Some(ms) = duration_ms {
            line.push_str(&format!(" durationMs={ms}"));
        }
        line
    }

    pub fn report(&self, operation: &str) {
        self.report_with_timing(operation, None);
    }

    pub fn report_with_timing(&self, operation: &str, duration_ms: Option<u128>) {
        let line = self.format_diagnostic(operation, duration_ms);
        eprintln!("{line}");
        if let Some(path) = DIAGNOSTIC_LOG_PATH.get() {
            append_diagnostic_line(path, &line);
        }
    }
}

fn append_diagnostic_line(path: &Path, line: &str) {
    let Ok(_guard) = DIAGNOSTIC_LOG_LOCK.lock() else {
        return;
    };
    if let Some(parent) = path.parent()
        && fs::create_dir_all(parent).is_err()
    {
        return;
    }
    if let Ok(meta) = fs::metadata(path)
        && meta.len() >= MAX_LOG_BYTES
    {
        let previous = path.with_extension("log.prev");
        let _ = fs::remove_file(&previous);
        let _ = fs::rename(path, &previous);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_lines_include_allowlisted_metadata_and_omit_paths() {
        let mut error = AppError::new("SCHEMA_TOO_NEW");
        error.details = Some(Box::new(Details {
            database_path: Some(r"C:\Users\private\AppData\Local\cue.sqlite3".into()),
            found_schema_version: Some(2),
            supported_schema_version: Some(1),
        }));
        let line = error.format_diagnostic("list_tasks", Some(14));
        assert!(line.contains("operation=list_tasks"));
        assert!(line.contains("code=SCHEMA_TOO_NEW"));
        assert!(line.contains("writeOutcome=notApplicable"));
        assert!(line.contains(&format!("diagnosticId={}", error.diagnostic_id)));
        assert!(line.contains("foundSchemaVersion=2"));
        assert!(line.contains("supportedSchemaVersion=1"));
        assert!(line.contains("durationMs=14"));
        assert!(!line.contains("private"));
        assert!(!line.contains("cue.sqlite3"));
    }

    #[test]
    fn unmatched_sqlite_engine_errors_map_to_internal_error_instead_of_invalid_data() {
        let oom = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOMEM),
            None,
        );
        assert_eq!(AppError::sql(oom).code, "INTERNAL_ERROR");
        let interrupted = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_INTERRUPT),
            None,
        );
        assert_eq!(AppError::sql(interrupted).code, "INTERNAL_ERROR");
        let conversion =
            rusqlite::Error::InvalidColumnType(0, "title".into(), rusqlite::types::Type::Integer);
        assert_eq!(AppError::sql(conversion).code, "DATABASE_INVALID_DATA");
    }

    #[test]
    fn diagnostic_log_rotates_bounded_file() {
        let temp = tempfile::tempdir_in(".").unwrap();
        let path = temp.path().join("logs").join("diagnostics.log");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, vec![b'x'; MAX_LOG_BYTES as usize]).unwrap();
        append_diagnostic_line(&path, "Cue operation=list_tasks code=INTERNAL_ERROR");
        assert!(path.with_extension("log.prev").exists());
        let content = fs::read_to_string(&path).unwrap();
        assert!(content.contains("operation=list_tasks"));
        assert!(content.len() < 1024);
    }
}
