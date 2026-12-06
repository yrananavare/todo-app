use crate::error::AppError;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use uuid::{Uuid, Variant, Version};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateTaskRequest {
    pub capture_id: String,
    pub title: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub revision: i64,
}

#[derive(Debug, Serialize)]
pub struct ListTasksResponse {
    pub tasks: Vec<Task>,
}

#[derive(Debug, Serialize)]
pub struct CreateTaskResponse {
    pub task: Task,
    pub replayed: bool,
}

pub fn validate_title(raw: &str) -> Result<String, AppError> {
    let title = raw.trim_matches(char::is_whitespace);
    if title.is_empty() {
        return Err(AppError::field("TITLE_EMPTY", "title"));
    }
    if title
        .chars()
        .any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}')
    {
        return Err(AppError::field("TITLE_CONTROL_CHARACTER", "title"));
    }
    if title.chars().count() > 240 {
        return Err(AppError::field("TITLE_TOO_LONG", "title"));
    }
    Ok(title.to_owned())
}

pub fn validate_id(raw: &str) -> Result<String, AppError> {
    let id =
        Uuid::parse_str(raw).map_err(|_| AppError::field("CAPTURE_ID_INVALID", "captureId"))?;
    if id.get_variant() != Variant::RFC4122
        || id.get_version() != Some(Version::Random)
        || id.to_string() != raw
    {
        return Err(AppError::field("CAPTURE_ID_INVALID", "captureId"));
    }
    Ok(id.to_string())
}

pub fn timestamp() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

impl Task {
    pub fn validate(&self) -> Result<(), AppError> {
        let valid_time = DateTime::parse_from_rfc3339(&self.created_at)
            .map(|time| {
                time.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Millis, true)
                    == self.created_at
            })
            .unwrap_or(false);
        if validate_id(&self.id).is_err()
            || !matches!(validate_title(&self.title), Ok(title) if title == self.title)
            || !valid_time
            || !(1..=9_007_199_254_740_991).contains(&self.revision)
        {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
        Ok(())
    }
}
