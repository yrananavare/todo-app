use crate::{database, error::AppError, model::*, storage::Storage};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyTask {
    title: String,
    notes: String,
    status: Status,
    importance: Importance,
    #[serde(deserialize_with = "required_option")]
    due_on: Option<String>,
    #[serde(deserialize_with = "required_option")]
    project_id: Option<String>,
    tag_ids: Vec<String>,
    subtasks: Vec<ChecklistItem>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyUpdate {
    operation_id: String,
    request_epoch: String,
    id: String,
    #[serde(deserialize_with = "safe_counter")]
    expected_revision: i64,
    #[serde(deserialize_with = "safe_counter")]
    expected_catalog_generation: i64,
    task: LegacyTask,
    complete_remaining_subtasks: bool,
    reopen_for_checklist: bool,
}
impl Storage {
    pub fn update_wire(&mut self, value: serde_json::Value) -> Result<MutationAck, AppError> {
        if value.get("task").and_then(|t| t.get("workMode")).is_some() {
            return self.update(
                serde_json::from_value(value)
                    .map_err(|_| AppError::new("REQUEST_VERSION_UNSUPPORTED"))?,
            );
        }
        let mut old: LegacyUpdate = serde_json::from_value(value)
            .map_err(|_| AppError::new("REQUEST_VERSION_UNSUPPORTED"))?;
        let mut task = EditableTask {
            title: old.task.title,
            notes: old.task.notes,
            status: old.task.status,
            importance: old.task.importance,
            due_on: old.task.due_on,
            project_id: old.task.project_id,
            tag_ids: old.task.tag_ids,
            subtasks: old.task.subtasks,
            work_mode: WorkMode::Active,
            waiting_reason: None,
            follow_up_on: None,
            estimate_minutes: None,
        };
        task.normalize()?;
        old.task = LegacyTask {
            title: task.title,
            notes: task.notes,
            status: task.status,
            importance: task.importance,
            due_on: task.due_on,
            project_id: task.project_id,
            tag_ids: task.tag_ids,
            subtasks: task.subtasks,
        };
        crate::task::validate_id(&old.operation_id)?;
        crate::task::validate_id(&old.request_epoch)?;
        let hash = database::fingerprint("update_task", &old)?;
        let saved = database::receipt(self.ensure_open()?, &old.request_epoch, &old.operation_id)?;
        let Some((saved, mut ack)) = saved else {
            return Err(AppError::new("REQUEST_VERSION_UNSUPPORTED"));
        };
        if hash != saved {
            return Err(AppError::new("OPERATION_ID_CONFLICT"));
        }
        ack.replayed = true;
        if self
            .unresolved_intent
            .as_ref()
            .is_some_and(|(e, id)| *e == old.request_epoch && *id == old.operation_id)
        {
            self.unresolved_intent = None;
        }
        Ok(ack)
    }
}
