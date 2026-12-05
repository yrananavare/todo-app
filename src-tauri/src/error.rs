use serde::Serialize;
use uuid::Uuid;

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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: &'static str,
    pub diagnostic_id: String,
    pub write_outcome: WriteOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Details>,
}

impl AppError {
    pub fn new(code: &'static str) -> Self {
        Self {
            code,
            diagnostic_id: Uuid::new_v4().to_string(),
            write_outcome: WriteOutcome::NotApplicable,
            field: None,
            details: None,
        }
    }

    pub fn field(code: &'static str, field: &'static str) -> Self {
        let mut error = Self::new(code);
        error.field = Some(field);
        error.write_outcome = WriteOutcome::NotCommitted;
        error
    }

    pub fn sql(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        let code = match error.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => "DATABASE_BUSY",
            Some(ErrorCode::ReadOnly) => "DATABASE_READ_ONLY",
            Some(ErrorCode::DiskFull) => "DISK_FULL",
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => "DATABASE_CORRUPT",
            Some(
                ErrorCode::CannotOpen | ErrorCode::PermissionDenied | ErrorCode::SystemIoFailure,
            ) => "DATABASE_UNAVAILABLE",
            _ => "DATABASE_INVALID_DATA",
        };
        Self::new(code)
    }

    pub fn report(&self, operation: &str) {
        eprintln!(
            "Cue operation={operation} code={} diagnosticId={}",
            self.code, self.diagnostic_id
        );
    }
}
