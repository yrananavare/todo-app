use crate::{
    error::AppError,
    task::{timestamp, validate_id, validate_title},
};
use chrono::{DateTime, Datelike, NaiveDate, SecondsFormat, Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;

pub const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub fn required_option<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d)
}
pub fn safe_counter<'de, D: serde::Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    let value = i64::deserialize(d)?;
    if !(1..=MAX_SAFE).contains(&value) {
        return Err(serde::de::Error::custom(
            "expected positive JSON-safe integer",
        ));
    }
    Ok(value)
}
pub fn optional_counter<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    let value = Option::<i64>::deserialize(d)?;
    if value.is_some_and(|n| !(1..=MAX_SAFE).contains(&n)) {
        return Err(serde::de::Error::custom(
            "expected null or positive JSON-safe integer",
        ));
    }
    Ok(value)
}

pub fn name_key(s: &str) -> String {
    s.nfc().collect::<String>().case_fold().nfc().collect()
}
pub fn checked_next(n: i64, code: &'static str) -> Result<i64, AppError> {
    if !(1..MAX_SAFE).contains(&n) {
        return Err(AppError::new(code));
    }
    Ok(n + 1)
}
pub fn valid_time(s: &str) -> bool {
    s.len() == 24
        && DateTime::parse_from_rfc3339(s).is_ok_and(|t| {
            (1..=9999).contains(&t.year())
                && t.nanosecond() < 1_000_000_000
                && t.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Millis, true)
                    == s
        })
}
pub fn valid_date(s: &str) -> bool {
    s.len() == 10
        && NaiveDate::parse_from_str(s, "%Y-%m-%d")
            .is_ok_and(|d| (1..=9999).contains(&d.year()) && d.format("%Y-%m-%d").to_string() == s)
}
pub fn notes(raw: &str) -> Result<String, AppError> {
    let s = raw.replace("\r\n", "\n").replace('\r', "\n");
    if s.chars().count() > 10000 {
        return Err(AppError::field("NOTES_TOO_LONG", "notes"));
    }
    if s.chars().any(|c| c.is_control() && c != '\t' && c != '\n') {
        return Err(AppError::field("NOTES_CONTROL_CHARACTER", "notes"));
    }
    Ok(s)
}
pub fn entity_name(raw: &str, tag: bool) -> Result<String, AppError> {
    let s = validate_title(raw).map_err(|_| AppError::field("NAME_INVALID", "name"))?;
    if s.chars().count() > if tag { 40 } else { 80 } {
        return Err(AppError::field("NAME_TOO_LONG", "name"));
    }
    Ok(s)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Todo,
    InProgress,
    Done,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Importance {
    None,
    Low,
    Medium,
    High,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum WorkMode {
    #[default]
    Active,
    Waiting,
    Someday,
}
pub fn waiting_reason(raw: &str) -> Result<String, AppError> {
    let s = raw.replace("\r\n", "\n").replace('\r', "\n");
    let s = s.trim_matches(char::is_whitespace).to_string();
    if s.is_empty() {
        return Err(AppError::field("WAITING_REASON_REQUIRED", "waitingReason"));
    }
    if s.chars().count() > 1000 || s.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(AppError::field("WAITING_REASON_INVALID", "waitingReason"));
    }
    Ok(s)
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistItem {
    pub id: String,
    pub title: String,
    pub completed: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditableTask {
    pub title: String,
    pub notes: String,
    pub status: Status,
    pub importance: Importance,
    #[serde(deserialize_with = "required_option")]
    pub due_on: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub project_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub subtasks: Vec<ChecklistItem>,
    pub work_mode: WorkMode,
    #[serde(deserialize_with = "required_option")]
    pub waiting_reason: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub follow_up_on: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub estimate_minutes: Option<i64>,
}
impl EditableTask {
    pub fn normalize(&mut self) -> Result<(), AppError> {
        self.title = validate_title(&self.title)?;
        self.notes = notes(&self.notes)?;
        if self.work_mode == WorkMode::Waiting {
            self.waiting_reason = Some(waiting_reason(
                self.waiting_reason.as_deref().unwrap_or(""),
            )?);
        } else if self.waiting_reason.is_some() || self.follow_up_on.is_some() {
            return Err(AppError::field("WAITING_REASON_INVALID", "workMode"));
        }
        if self.follow_up_on.as_ref().is_some_and(|d| !valid_date(d)) {
            return Err(AppError::field("DATE_INVALID", "followUpOn"));
        }
        if self
            .estimate_minutes
            .is_some_and(|n| !(1..=1440).contains(&n))
        {
            return Err(AppError::field("ESTIMATE_INVALID", "estimateMinutes"));
        }
        if self.due_on.as_ref().is_some_and(|d| !valid_date(d)) {
            return Err(AppError::field("DATE_INVALID", "dueOn"));
        }
        if let Some(id) = &self.project_id {
            validate_id(id)?;
        }
        let mut tags = HashSet::new();
        for id in &self.tag_ids {
            validate_id(id)?;
            if !tags.insert(id) {
                return Err(AppError::field("REFERENCE_DUPLICATE", "tagIds"));
            }
        }
        self.tag_ids.sort();
        let mut ids = HashSet::new();
        for child in &mut self.subtasks {
            validate_id(&child.id)?;
            child.title = validate_title(&child.title)?;
            if !ids.insert(child.id.clone()) {
                return Err(AppError::field("CHECKLIST_INVALID", "subtasks"));
            }
        }
        Ok(())
    }
}

// Explicit fields keep the portable format strict; serde flatten cannot deny unknown fields.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskDetail {
    pub id: String,
    pub capture_order: i64,
    pub title: String,
    pub notes: String,
    pub status: Status,
    pub importance: Importance,
    #[serde(deserialize_with = "required_option")]
    pub due_on: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub project_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub subtasks: Vec<ChecklistItem>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(deserialize_with = "required_option")]
    pub completed_at: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub archived_at: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub trashed_at: Option<String>,
    pub revision: i64,
    pub work_mode: WorkMode,
    #[serde(deserialize_with = "required_option")]
    pub waiting_reason: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub follow_up_on: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub estimate_minutes: Option<i64>,
    pub last_progress_at: String,
    #[serde(deserialize_with = "required_option")]
    pub last_reviewed_at: Option<String>,
}
impl TaskDetail {
    pub fn editable(&self) -> EditableTask {
        EditableTask {
            title: self.title.clone(),
            notes: self.notes.clone(),
            status: self.status.clone(),
            importance: self.importance.clone(),
            due_on: self.due_on.clone(),
            project_id: self.project_id.clone(),
            tag_ids: self.tag_ids.clone(),
            subtasks: self.subtasks.clone(),
            work_mode: self.work_mode.clone(),
            waiting_reason: self.waiting_reason.clone(),
            follow_up_on: self.follow_up_on.clone(),
            estimate_minutes: self.estimate_minutes,
        }
    }
    pub fn set_editable(&mut self, e: EditableTask) {
        self.title = e.title;
        self.notes = e.notes;
        self.status = e.status;
        self.importance = e.importance;
        self.due_on = e.due_on;
        self.project_id = e.project_id;
        self.tag_ids = e.tag_ids;
        self.subtasks = e.subtasks;
        self.work_mode = e.work_mode;
        self.waiting_reason = e.waiting_reason;
        self.follow_up_on = e.follow_up_on;
        self.estimate_minutes = e.estimate_minutes;
    }
    pub fn capture(id: String, title: String, order: i64) -> Self {
        let now = timestamp();
        Self {
            id,
            title,
            capture_order: order,
            notes: String::new(),
            status: Status::Todo,
            importance: Importance::None,
            due_on: None,
            project_id: None,
            tag_ids: vec![],
            subtasks: vec![],
            created_at: now.clone(),
            updated_at: now.clone(),
            completed_at: None,
            archived_at: None,
            trashed_at: None,
            revision: 1,
            work_mode: WorkMode::Active,
            waiting_reason: None,
            follow_up_on: None,
            estimate_minutes: None,
            last_progress_at: now,
            last_reviewed_at: None,
        }
    }
    pub fn validate(&self) -> Result<(), AppError> {
        validate_id(&self.id)?;
        if self.work_mode == WorkMode::Waiting {
            let reason = self
                .waiting_reason
                .as_deref()
                .ok_or_else(|| AppError::new("WAITING_REASON_REQUIRED"))?;
            if waiting_reason(reason)? != reason {
                return Err(AppError::new("WAITING_REASON_INVALID"));
            }
        } else if self.waiting_reason.is_some() || self.follow_up_on.is_some() {
            return Err(AppError::new("WAITING_REASON_INVALID"));
        }
        if self.follow_up_on.as_ref().is_some_and(|d| !valid_date(d)) {
            return Err(AppError::field("DATE_INVALID", "followUpOn"));
        }
        if self
            .estimate_minutes
            .is_some_and(|n| !(1..=1440).contains(&n))
        {
            return Err(AppError::new("ESTIMATE_INVALID"));
        }
        if !valid_time(&self.last_progress_at)
            || self
                .last_reviewed_at
                .as_ref()
                .is_some_and(|t| !valid_time(t))
            || (self.work_mode == WorkMode::Someday && self.status == Status::InProgress)
        {
            return Err(AppError::new("BACKUP_GRAPH_INVALID"));
        }
        let canonical_title = validate_title(&self.title)?;
        let canonical_notes = notes(&self.notes)?;
        if self.due_on.as_ref().is_some_and(|d| !valid_date(d)) {
            return Err(AppError::field("DATE_INVALID", "dueOn"));
        }
        if let Some(id) = &self.project_id {
            validate_id(id)?;
        }
        let mut tags = HashSet::new();
        for id in &self.tag_ids {
            validate_id(id)?;
            if !tags.insert(id) {
                return Err(AppError::field("REFERENCE_DUPLICATE", "tagIds"));
            }
        }
        let mut children = HashSet::new();
        let mut canonical_children = true;
        for child in &self.subtasks {
            validate_id(&child.id)?;
            canonical_children &= validate_title(&child.title)? == child.title;
            if !children.insert(&child.id) {
                return Err(AppError::field("CHECKLIST_INVALID", "subtasks"));
            }
        }
        if canonical_title != self.title
            || canonical_notes != self.notes
            || !canonical_children
            || !(1..=MAX_SAFE).contains(&self.revision)
            || !(1..=MAX_SAFE).contains(&self.capture_order)
            || !valid_time(&self.created_at)
            || !valid_time(&self.updated_at)
            || [&self.completed_at, &self.archived_at, &self.trashed_at]
                .iter()
                .any(|t| t.as_ref().is_some_and(|s| !valid_time(s)))
            || (self.status == Status::Done) != self.completed_at.is_some()
            || (self.status == Status::Done && self.subtasks.iter().any(|s| !s.completed))
        {
            return Err(AppError::new("BACKUP_GRAPH_INVALID"));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entity {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}
impl Entity {
    pub fn validate(&self, tag: bool) -> Result<(), AppError> {
        validate_id(&self.id)?;
        if entity_name(&self.name, tag)? != self.name
            || !valid_time(&self.created_at)
            || !valid_time(&self.updated_at)
            || !(1..=MAX_SAFE).contains(&self.revision)
        {
            return Err(AppError::new("BACKUP_GRAPH_INVALID"));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Dataset {
    pub projects: Vec<Entity>,
    pub tags: Vec<Entity>,
    pub tasks: Vec<TaskDetail>,
    pub day_plans: Vec<crate::planning::DayPlan>,
    pub planning_settings: crate::planning::PlanningSettings,
    #[serde(skip)]
    pub reviews: crate::review::ReviewState,
}
impl Dataset {
    pub fn validate(&self) -> Result<(), AppError> {
        self.validate_with(None)
    }
    /// Validates a dataset derived from `before`, which already passed `validate`. A task identical to its predecessor
    /// at the same position would yield the same per-task result, so it is not re-checked; everything that involves
    /// more than one record (ids, order keys, references, plans, reviews) is still checked in full.
    pub fn validate_against(&self, before: &Dataset) -> Result<(), AppError> {
        let result = self.validate_with(Some(before));
        #[cfg(test)]
        assert_eq!(
            result.is_ok(),
            self.validate().is_ok(),
            "incremental and full validation must agree"
        );
        result
    }
    fn validate_with(&self, before: Option<&Dataset>) -> Result<(), AppError> {
        for (entities, tag) in [(&self.projects, false), (&self.tags, true)] {
            let mut ids = HashSet::new();
            let mut keys = HashSet::new();
            for e in entities {
                e.validate(tag)?;
                if !ids.insert(&e.id) || !keys.insert(name_key(&e.name)) {
                    return Err(AppError::new("BACKUP_GRAPH_INVALID"));
                }
            }
        }
        let projects: HashSet<_> = self.projects.iter().map(|e| &e.id).collect();
        let tags: HashSet<_> = self.tags.iter().map(|e| &e.id).collect();
        let mut ids = HashSet::new();
        let mut orders = HashSet::new();
        for (index, t) in self.tasks.iter().enumerate() {
            if !before.is_some_and(|b| b.tasks.get(index) == Some(t)) {
                t.validate()?;
            }
            if !ids.insert(&t.id)
                || !orders.insert(t.capture_order)
                || t.project_id
                    .as_ref()
                    .is_some_and(|id| !projects.contains(id))
                || t.tag_ids.iter().any(|id| !tags.contains(id))
            {
                return Err(AppError::new("BACKUP_GRAPH_INVALID"));
            }
        }
        crate::planning::validate_graph(self)?;
        self.reviews.validate()?;
        Ok(())
    }
    pub fn canonicalize(&mut self) {
        self.projects.sort_by(|a, b| a.id.cmp(&b.id));
        self.tags.sort_by(|a, b| a.id.cmp(&b.id));
        self.tasks.sort_by_key(|t| t.capture_order);
        self.day_plans.sort_by(|a, b| a.date.cmp(&b.date));
        for t in &mut self.tasks {
            t.tag_ids.sort();
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub title: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_catalog_generation: i64,
    pub task: EditableTask,
    pub complete_remaining_subtasks: bool,
    pub reopen_for_checklist: bool,
    pub confirm_stop_work: bool,
    pub confirm_unplan: bool,
    #[serde(deserialize_with = "required_option")]
    pub plan_guard: Option<crate::planning::PlanGuard>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub status: Status,
    pub complete_remaining_subtasks: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Lifecycle {
    Archive,
    Unarchive,
    Trash,
    Restore,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LifecycleRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub action: Lifecycle,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveEntityRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub id: String,
    pub name: String,
    #[serde(deserialize_with = "optional_counter")]
    pub expected_revision: Option<i64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveEntityRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupChanges {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupEffects {
    pub projects: GroupChanges,
    pub tags: GroupChanges,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Effect {
    #[serde(rename_all = "camelCase")]
    Task {
        task_id: String,
        revision: i64,
        changed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Project { id: String, affected_tasks: usize },
    #[serde(rename_all = "camelCase")]
    Tag { id: String, affected_tasks: usize },
    #[serde(rename_all = "camelCase")]
    Plan {
        plans: Vec<crate::planning::PlanRevision>,
        activated_tasks: Vec<crate::planning::TaskRevision>,
        changed: bool,
    },
    #[serde(rename_all = "camelCase")]
    TaskPlan {
        task_id: String,
        revision: i64,
        changed: bool,
        plans: Vec<crate::planning::PlanRevision>,
    },
    #[serde(rename_all = "camelCase")]
    Settings { revision: i64, changed: bool },
    #[serde(rename_all = "camelCase")]
    Review {
        run_id: String,
        revision: i64,
        state: crate::review::RunState,
        remaining_entities: usize,
        changed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Import {
        added: usize,
        updated: usize,
        unchanged: usize,
        kept_local: usize,
        removed: usize,
        group_changes: GroupEffects,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MutationAck {
    pub operation_id: String,
    pub request_epoch: String,
    pub result_epoch: String,
    pub committed_generation: i64,
    pub replayed: bool,
    pub effect: Effect,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub recovery_copy_id: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedEntity {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
    pub affected_tasks: usize,
    pub open_tasks: usize,
    pub completed_tasks: usize,
    pub actionable_tasks: usize,
    pub waiting_tasks: usize,
}
#[derive(Clone, Debug, Serialize)]
pub struct Catalog {
    pub projects: Vec<NamedEntity>,
    pub tags: Vec<NamedEntity>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogResponse {
    pub epoch: String,
    pub generation: i64,
    pub projects: Vec<NamedEntity>,
    pub tags: Vec<NamedEntity>,
}
#[derive(Clone, Debug, Serialize)]
pub struct DetailResponse {
    pub task: TaskView,
    pub epoch: String,
    pub generation: i64,
    pub catalog: Catalog,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    #[serde(flatten)]
    pub task: TaskDetail,
    pub planned_on: Option<String>,
    pub plan_revision: Option<i64>,
}
impl TaskView {
    pub fn of(t: &TaskDetail, data: &Dataset) -> Self {
        let plan = crate::planning::assignment(data, &t.id);
        Self {
            task: t.clone(),
            planned_on: plan.map(|p| p.date.clone()),
            plan_revision: plan.map(|p| p.revision),
        }
    }
}
impl std::ops::Deref for TaskView {
    type Target = TaskDetail;
    fn deref(&self) -> &Self::Target {
        &self.task
    }
}
#[derive(Clone, Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct EmptyRequest {}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdRequest {
    pub id: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationRequest {
    pub request_epoch: String,
    pub operation_id: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum OperationStatus {
    #[serde(rename_all = "camelCase")]
    Committed {
        current_epoch: String,
        ack: Box<MutationAck>,
    },
    #[serde(rename_all = "camelCase")]
    NotFound { current_epoch: String },
}
pub fn catalog(data: &Dataset) -> Catalog {
    let list = |entities: &Vec<Entity>, tag: bool| {
        let mut out: Vec<_> = entities
            .iter()
            .map(|e| {
                let matches: Vec<_> = data
                    .tasks
                    .iter()
                    .filter(|t| {
                        if tag {
                            t.tag_ids.contains(&e.id)
                        } else {
                            t.project_id.as_ref() == Some(&e.id)
                        }
                    })
                    .collect();
                NamedEntity {
                    id: e.id.clone(),
                    name: e.name.clone(),
                    created_at: e.created_at.clone(),
                    updated_at: e.updated_at.clone(),
                    revision: e.revision,
                    affected_tasks: matches.len(),
                    actionable_tasks: matches
                        .iter()
                        .filter(|t| {
                            crate::planning::live_open(t) && t.work_mode == WorkMode::Active
                        })
                        .count(),
                    waiting_tasks: matches
                        .iter()
                        .filter(|t| {
                            crate::planning::live_open(t) && t.work_mode == WorkMode::Waiting
                        })
                        .count(),
                    open_tasks: matches
                        .iter()
                        .filter(|t| {
                            t.trashed_at.is_none()
                                && t.archived_at.is_none()
                                && t.status != Status::Done
                        })
                        .count(),
                    completed_tasks: matches
                        .iter()
                        .filter(|t| {
                            t.trashed_at.is_none()
                                && t.archived_at.is_none()
                                && t.status == Status::Done
                        })
                        .count(),
                }
            })
            .collect();
        out.sort_by(|a, b| {
            name_key(&a.name)
                .cmp(&name_key(&b.name))
                .then(a.id.cmp(&b.id))
        });
        out
    };
    Catalog {
        projects: list(&data.projects, false),
        tags: list(&data.tags, true),
    }
}
