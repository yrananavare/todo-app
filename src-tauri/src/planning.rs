use crate::{
    database, domain,
    error::AppError,
    model::*,
    query::{Cursor, Filters, TaskSummary},
    storage::Storage,
    task::{timestamp, validate_id},
};
use chrono::Local;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub const TABLES: &[(&str, &str)] = &[
    (
        "day_plans",
        "CREATE TABLE day_plans (date TEXT PRIMARY KEY NOT NULL, budget_minutes INTEGER CHECK(budget_minutes BETWEEN 0 AND 1440), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT",
    ),
    (
        "plan_entries",
        "CREATE TABLE plan_entries (task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, plan_on TEXT NOT NULL REFERENCES day_plans(date) ON DELETE RESTRICT, position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9007199254740991), focus INTEGER NOT NULL CHECK(focus IN (0,1)), UNIQUE(plan_on, position)) STRICT",
    ),
    (
        "planning_settings",
        "CREATE TABLE planning_settings (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), focus_target INTEGER NOT NULL CHECK(focus_target BETWEEN 1 AND 99), wip_limit INTEGER CHECK(wip_limit BETWEEN 1 AND 99), stale_after_days INTEGER NOT NULL CHECK(stale_after_days BETWEEN 0 AND 3650), revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), updated_at TEXT NOT NULL) STRICT",
    ),
    (
        "tasks_mode_progress",
        "CREATE INDEX tasks_mode_progress ON tasks(work_mode, last_progress_at, sequence)",
    ),
    (
        "tasks_follow_up",
        "CREATE INDEX tasks_follow_up ON tasks(follow_up_on, sequence)",
    ),
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanEntry {
    pub task_id: String,
    pub focus: bool,
}
pub fn plan_index(data: &Dataset) -> HashMap<&str, (&DayPlan, usize)> {
    data.day_plans
        .iter()
        .flat_map(|p| {
            p.entries
                .iter()
                .enumerate()
                .map(move |(i, e)| (e.task_id.as_str(), (p, i)))
        })
        .collect()
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DayPlan {
    pub date: String,
    #[serde(deserialize_with = "required_option")]
    pub budget_minutes: Option<i64>,
    pub entries: Vec<PlanEntry>,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanningSettings {
    pub focus_target: i64,
    #[serde(deserialize_with = "required_option")]
    pub wip_limit: Option<i64>,
    pub stale_after_days: i64,
    pub revision: i64,
    pub updated_at: String,
}
impl Default for PlanningSettings {
    fn default() -> Self {
        Self {
            focus_target: 3,
            wip_limit: Some(3),
            stale_after_days: 7,
            revision: 1,
            updated_at: "1970-01-01T00:00:00.000Z".into(),
        }
    }
}
impl PlanningSettings {
    pub fn validate(&self) -> Result<(), AppError> {
        if !(1..=99).contains(&self.focus_target)
            || self.wip_limit.is_some_and(|n| !(1..=99).contains(&n))
            || !(0..=3650).contains(&self.stale_after_days)
            || !(1..=MAX_SAFE).contains(&self.revision)
            || !valid_time(&self.updated_at)
        {
            return Err(AppError::new("PLANNING_SETTINGS_INVALID"));
        }
        Ok(())
    }
}
pub fn live(t: &TaskDetail) -> bool {
    t.archived_at.is_none() && t.trashed_at.is_none()
}
pub fn live_open(t: &TaskDetail) -> bool {
    live(t) && t.status != Status::Done
}
pub fn assignment<'a>(data: &'a Dataset, id: &str) -> Option<&'a DayPlan> {
    data.day_plans
        .iter()
        .find(|p| p.entries.iter().any(|e| e.task_id == id))
}
pub fn today() -> Result<String, AppError> {
    let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
    check_date(&date)?;
    Ok(date)
}
pub fn check_date(date: &str) -> Result<(), AppError> {
    if !valid_date(date) {
        return Err(AppError::field("DATE_INVALID", "date"));
    }
    Ok(())
}
pub fn check_generation(expected: i64, actual: i64) -> Result<(), AppError> {
    if expected != actual {
        return Err(AppError::new("CATALOG_CHANGED"));
    }
    Ok(())
}
pub fn validate_graph(data: &Dataset) -> Result<(), AppError> {
    data.planning_settings.validate()?;
    let tasks = task_index(data);
    let mut dates = HashSet::new();
    let mut assigned = HashSet::new();
    for p in &data.day_plans {
        check_date(&p.date)?;
        if !dates.insert(&p.date)
            || !(1..=MAX_SAFE).contains(&p.revision)
            || !valid_time(&p.created_at)
            || !valid_time(&p.updated_at)
            || p.budget_minutes.is_some_and(|n| !(0..=1440).contains(&n))
        {
            return Err(AppError::new("BACKUP_GRAPH_INVALID"));
        }
        for e in &p.entries {
            validate_id(&e.task_id)?;
            let t = tasks
                .get(e.task_id.as_str())
                .ok_or_else(|| AppError::new("REFERENCE_MISSING"))?;
            if !assigned.insert(&e.task_id) {
                return Err(AppError::new("PLAN_ENTRY_DUPLICATE"));
            }
            if t.work_mode == WorkMode::Someday {
                return Err(AppError::new("SOMEDAY_PLAN_CONFLICT"));
            }
        }
    }
    Ok(())
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanGuard {
    pub date: String,
    #[serde(deserialize_with = "optional_counter")]
    pub expected_revision: Option<i64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanVector {
    pub date: String,
    #[serde(deserialize_with = "required_option")]
    pub budget_minutes: Option<i64>,
    pub entries: Vec<PlanEntry>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewedMove {
    pub task_id: String,
    pub from_date: String,
    pub to_date: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Activation {
    pub task_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_task_revision: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanChange {
    pub guards: Vec<PlanGuard>,
    pub plans: Vec<PlanVector>,
    pub moves: Vec<ReviewedMove>,
    pub activations: Vec<Activation>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavePlanRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub guards: Vec<PlanGuard>,
    pub plans: Vec<PlanVector>,
    pub moves: Vec<ReviewedMove>,
    pub activations: Vec<Activation>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanRevision {
    pub date: String,
    pub revision: i64,
    pub changed: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskRevision {
    pub id: String,
    pub revision: i64,
}
pub fn guard(data: &Dataset, g: &PlanGuard) -> Result<(), AppError> {
    check_date(&g.date)?;
    if data
        .day_plans
        .iter()
        .find(|p| p.date == g.date)
        .map(|p| p.revision)
        != g.expected_revision
    {
        return Err(AppError::new("PLAN_CONFLICT"));
    }
    Ok(())
}
pub fn change_plan(data: &mut Dataset, c: &PlanChange) -> Result<Effect, AppError> {
    let mut dates = HashSet::new();
    if c.plans.is_empty() || c.guards.len() != c.plans.len() {
        return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
    }
    for p in &c.plans {
        check_date(&p.date)?;
        if !dates.insert(p.date.clone())
            || c.guards.iter().filter(|g| g.date == p.date).count() != 1
        {
            return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
        }
        if p.budget_minutes.is_some_and(|n| !(0..=1440).contains(&n)) {
            return Err(AppError::field("CAPACITY_INVALID", "budgetMinutes"));
        }
        guard(data, c.guards.iter().find(|g| g.date == p.date).unwrap())?;
    }
    let before = data.clone();
    let before_index = plan_index(&before);
    let before_tasks: HashMap<&str, &TaskDetail> =
        before.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let now = timestamp();
    let mut effects = Vec::new();
    for vector in &c.plans {
        if let Some(p) = data.day_plans.iter_mut().find(|p| p.date == vector.date) {
            let changed = p.budget_minutes != vector.budget_minutes || p.entries != vector.entries;
            if changed {
                p.budget_minutes = vector.budget_minutes;
                p.entries = vector.entries.clone();
                p.revision = checked_next(p.revision, "REVISION_EXHAUSTED")?;
                p.updated_at = now.clone();
            }
            effects.push(PlanRevision {
                date: p.date.clone(),
                revision: p.revision,
                changed,
            });
        } else {
            // Plans stay in date order, exactly as a fresh database read returns them, because the committed
            // dataset is retained and reused by the next command.
            let at = data.day_plans.partition_point(|p| p.date < vector.date);
            data.day_plans.insert(
                at,
                DayPlan {
                    date: vector.date.clone(),
                    budget_minutes: vector.budget_minutes,
                    entries: vector.entries.clone(),
                    created_at: now.clone(),
                    updated_at: now.clone(),
                    revision: 1,
                },
            );
            effects.push(PlanRevision {
                date: vector.date.clone(),
                revision: 1,
                changed: true,
            });
        }
    }
    let mut assigned = HashSet::new();
    let mut moves = Vec::new();
    let mut needs_activation = HashSet::new();
    for p in &data.day_plans {
        let mut in_plan = HashSet::new();
        for e in &p.entries {
            validate_id(&e.task_id)?;
            if !in_plan.insert(&e.task_id) {
                return Err(AppError::new("PLAN_ENTRY_DUPLICATE"));
            }
            if !assigned.insert(e.task_id.clone()) {
                return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
            }
            let t = before_tasks
                .get(e.task_id.as_str())
                .copied()
                .ok_or_else(|| AppError::new("REFERENCE_MISSING"))?;
            let old = before_index.get(e.task_id.as_str()).map(|(p, _)| *p);
            if old.is_none_or(|old| old.date != p.date) {
                if !live_open(t) {
                    return Err(AppError::new("PLAN_TASK_UNAVAILABLE"));
                }
                if let Some(old) = old {
                    if !dates.contains(&old.date) {
                        return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
                    }
                    moves.push(ReviewedMove {
                        task_id: e.task_id.clone(),
                        from_date: old.date.clone(),
                        to_date: p.date.clone(),
                    });
                }
                if t.work_mode == WorkMode::Someday {
                    needs_activation.insert(e.task_id.clone());
                }
            } else if !live_open(t)
                && e.focus
                && old
                    .and_then(|p| p.entries.iter().find(|x| x.task_id == e.task_id))
                    .is_some_and(|e| !e.focus)
            {
                return Err(AppError::new("PLAN_TASK_UNAVAILABLE"));
            }
        }
    }
    if moves.len() != c.moves.len()
        || moves
            .iter()
            .any(|m| c.moves.iter().filter(|x| *x == m).count() != 1)
    {
        return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
    }
    let mut activated = Vec::new();
    for a in &c.activations {
        if !needs_activation.remove(&a.task_id) {
            return Err(AppError::new("SOMEDAY_PLAN_CONFLICT"));
        }
        let t = domain::task_mut(data, &a.task_id, a.expected_task_revision, false)?;
        let old = t.clone();
        t.work_mode = WorkMode::Active;
        domain::finish_task(t, old)?;
        activated.push(TaskRevision {
            id: t.id.clone(),
            revision: t.revision,
        });
    }
    if !needs_activation.is_empty() {
        return Err(AppError::new("SOMEDAY_PLAN_CONFLICT"));
    }
    validate_graph(data)?;
    Ok(Effect::Plan {
        changed: effects.iter().any(|p| p.changed) || !activated.is_empty(),
        plans: effects,
        activated_tasks: activated,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkModeRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub work_mode: WorkMode,
    #[serde(deserialize_with = "required_option")]
    pub waiting_reason: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub follow_up_on: Option<String>,
    pub confirm_stop_work: bool,
    pub confirm_unplan: bool,
    #[serde(deserialize_with = "required_option")]
    pub plan_guard: Option<PlanGuard>,
}
pub fn mode_consequences(
    data: &mut Dataset,
    id: &str,
    mode: &WorkMode,
    stop: bool,
    unplan: bool,
    g: Option<&PlanGuard>,
) -> Result<Vec<PlanRevision>, AppError> {
    let old = data
        .tasks
        .iter()
        .find(|t| t.id == id)
        .ok_or_else(|| AppError::new("TASK_NOT_FOUND"))?;
    let mut effects = Vec::new();
    if *mode == WorkMode::Someday && old.work_mode != WorkMode::Someday {
        if old.status == Status::InProgress && !stop {
            return Err(AppError::new("WORK_MODE_CONFIRMATION_REQUIRED"));
        }
        if let Some(p) = assignment(data, id) {
            if !unplan || g.is_none_or(|g| g.date != p.date) {
                return Err(AppError::new("WORK_MODE_CONFIRMATION_REQUIRED"));
            }
            guard(data, g.unwrap())?;
            let date = p.date.clone();
            effects.push(remove_assignment(data, id, &date)?);
        } else if g.is_some() {
            return Err(AppError::new("PLAN_CONFLICT"));
        }
    } else if g.is_some() {
        return Err(AppError::new("PLAN_CONFLICT"));
    }
    Ok(effects)
}
pub fn remove_assignment(
    data: &mut Dataset,
    id: &str,
    date: &str,
) -> Result<PlanRevision, AppError> {
    let p = data
        .day_plans
        .iter_mut()
        .find(|p| p.date == date)
        .ok_or_else(|| AppError::new("PLAN_CONFLICT"))?;
    let old = p.entries.len();
    p.entries.retain(|e| e.task_id != id);
    if p.entries.len() == old {
        return Err(AppError::new("PLAN_CONFLICT"));
    }
    p.revision = checked_next(p.revision, "REVISION_EXHAUSTED")?;
    p.updated_at = timestamp();
    Ok(PlanRevision {
        date: p.date.clone(),
        revision: p.revision,
        changed: true,
    })
}
pub fn set_mode(data: &mut Dataset, r: &WorkModeRequest) -> Result<Effect, AppError> {
    domain::task_mut(data, &r.id, r.expected_revision, false)?;
    let plans = mode_consequences(
        data,
        &r.id,
        &r.work_mode,
        r.confirm_stop_work,
        r.confirm_unplan,
        r.plan_guard.as_ref(),
    )?;
    let t = domain::task_mut(data, &r.id, r.expected_revision, false)?;
    let old = t.clone();
    let mut edit = t.editable();
    edit.work_mode = r.work_mode.clone();
    edit.waiting_reason = r.waiting_reason.clone();
    edit.follow_up_on = r.follow_up_on.clone();
    if edit.work_mode == WorkMode::Someday && edit.status == Status::InProgress {
        edit.status = Status::Todo;
    }
    edit.normalize()?;
    t.set_editable(edit);
    domain::finish_task(t, old.clone())?;
    Ok(Effect::TaskPlan {
        task_id: t.id.clone(),
        revision: t.revision,
        changed: *t != old || !plans.is_empty(),
        plans,
    })
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProgressRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
}
pub fn mark_progress(data: &mut Dataset, id: &str, revision: i64) -> Result<Effect, AppError> {
    let t = domain::task_mut(data, id, revision, false)?;
    if !live_open(t) || t.work_mode == WorkMode::Someday {
        return Err(AppError::new("PLAN_TASK_UNAVAILABLE"));
    }
    let old = t.clone();
    t.last_progress_at = timestamp();
    domain::finish_task(t, old)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub focus_target: i64,
    #[serde(deserialize_with = "required_option")]
    pub wip_limit: Option<i64>,
    pub stale_after_days: i64,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Capacity {
    pub known_minutes: i64,
    pub completed_minutes: i64,
    pub unknown_count: usize,
    pub unavailable_count: usize,
    pub entry_count: usize,
    pub focus_count: usize,
    pub budget_minutes: Option<i64>,
    pub over_minutes: i64,
    pub unallocated_minutes: Option<i64>,
}
pub type TaskIndex<'a> = HashMap<&'a str, &'a TaskDetail>;
pub fn task_index(data: &Dataset) -> TaskIndex<'_> {
    data.tasks.iter().map(|t| (t.id.as_str(), t)).collect()
}
pub fn capacity(data: &Dataset, entries: &[PlanEntry], budget: Option<i64>) -> Capacity {
    capacity_in(&task_index(data), entries, budget)
}
pub fn capacity_in(tasks: &TaskIndex, entries: &[PlanEntry], budget: Option<i64>) -> Capacity {
    let mut out = Capacity {
        known_minutes: 0,
        completed_minutes: 0,
        unknown_count: 0,
        unavailable_count: 0,
        entry_count: entries.len(),
        focus_count: 0,
        budget_minutes: budget,
        over_minutes: 0,
        unallocated_minutes: None,
    };
    for e in entries {
        if let Some(t) = tasks.get(e.task_id.as_str()) {
            if let Some(n) = t.estimate_minutes {
                out.known_minutes += n;
                if t.status == Status::Done {
                    out.completed_minutes += n;
                }
            } else {
                out.unknown_count += 1;
            }
            out.unavailable_count += usize::from(!live(t));
            out.focus_count += usize::from(live_open(t) && e.focus);
        }
    }
    if let Some(b) = budget {
        out.over_minutes = (out.known_minutes - b).max(0);
        if out.unknown_count == 0 {
            out.unallocated_minutes = Some((b - out.known_minutes).max(0));
        }
    }
    out
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wip {
    pub count: usize,
    pub waiting_count: usize,
    pub limit: Option<i64>,
    pub over_limit: bool,
}
pub fn wip(data: &Dataset) -> Wip {
    let tasks: Vec<_> = data
        .tasks
        .iter()
        .filter(|t| live(t) && t.status == Status::InProgress)
        .collect();
    Wip {
        count: tasks.len(),
        waiting_count: tasks
            .iter()
            .filter(|t| t.work_mode == WorkMode::Waiting)
            .count(),
        limit: data.planning_settings.wip_limit,
        over_limit: data
            .planning_settings
            .wip_limit
            .is_some_and(|n| tasks.len() > n as usize),
    }
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    pub carryovers: usize,
    pub deadlines: usize,
    pub followups: usize,
    pub distinct_tasks: usize,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    pub date: String,
    pub budget_minutes: Option<i64>,
    pub entries: Vec<PlanEntry>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub revision: Option<i64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanningSnapshot {
    pub epoch: String,
    pub generation: i64,
    pub local_date: String,
    pub settings: PlanningSettings,
    pub plan: PlanView,
    pub capacity: Capacity,
    pub wip: Wip,
    pub attention: Attention,
    pub review_runs: Vec<crate::review::ReviewRun>,
    pub migration_disclosure: bool,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DateRequest {
    pub date: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewPlanRequest {
    pub date: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub change: PlanChange,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftPreview {
    pub epoch: String,
    pub generation: i64,
    pub date: String,
    pub capacity: Capacity,
    pub wip: Wip,
    pub settings: PlanningSettings,
    pub capacities: Vec<crate::portability::CapacityChange>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Section {
    Ready,
    Waiting,
    Completed,
    Unavailable,
    Carryovers,
    Deadlines,
    Followups,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverviewRequest {
    pub date: String,
    pub section: Section,
    pub query: String,
    pub filters: Filters,
    #[serde(deserialize_with = "required_option")]
    pub cursor: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    #[serde(flatten)]
    pub snapshot: PlanningSnapshot,
    pub section: Section,
    pub tasks: Vec<TaskSummary>,
    pub total: usize,
    pub next_cursor: Option<String>,
}
pub fn snapshot(
    data: &Dataset,
    epoch: String,
    generation: i64,
    date: &str,
    today: &str,
) -> PlanningSnapshot {
    let existing = data.day_plans.iter().find(|p| p.date == date);
    let plan = PlanView {
        date: date.into(),
        budget_minutes: existing.and_then(|p| p.budget_minutes),
        entries: existing.map(|p| p.entries.clone()).unwrap_or_default(),
        created_at: existing.map(|p| p.created_at.clone()),
        updated_at: existing.map(|p| p.updated_at.clone()),
        revision: existing.map(|p| p.revision),
    };
    let mut attention = Attention::default();
    let index = plan_index(data);
    for t in data.tasks.iter().filter(|t| live_open(t)) {
        let carry = index
            .get(t.id.as_str())
            .is_some_and(|(p, _)| p.date.as_str() < today);
        let due = t.due_on.as_deref().is_some_and(|d| d <= today);
        let follow = t.work_mode == WorkMode::Waiting
            && t.follow_up_on.as_deref().is_some_and(|d| d <= today);
        attention.carryovers += usize::from(carry);
        attention.deadlines += usize::from(due);
        attention.followups += usize::from(follow);
        attention.distinct_tasks += usize::from(carry || due || follow);
    }
    PlanningSnapshot {
        epoch,
        generation,
        local_date: today.into(),
        settings: data.planning_settings.clone(),
        capacity: capacity(data, &plan.entries, plan.budget_minutes),
        plan,
        wip: wip(data),
        attention,
        review_runs: data.reviews.runs.clone(),
        migration_disclosure: false,
    }
}
impl Storage {
    pub fn preview_day_plan(&mut self, r: PreviewPlanRequest) -> Result<DraftPreview, AppError> {
        check_date(&r.date)?;
        validate_id(&r.request_epoch)?;
        let (before, epoch, generation) = self.snapshot_shared()?;
        if epoch != r.request_epoch {
            return Err(AppError::new("STALE_DATASET"));
        }
        check_generation(r.expected_generation, generation)?;
        let mut data = (*before).clone();
        change_plan(&mut data, &r.change)?;
        let plan = data
            .day_plans
            .iter()
            .find(|p| p.date == r.date)
            .ok_or_else(|| AppError::new("PLAN_SOURCE_REQUIRED"))?;
        Ok(DraftPreview {
            epoch,
            generation,
            date: r.date,
            capacity: capacity(&data, &plan.entries, plan.budget_minutes),
            wip: wip(&data),
            capacities: crate::portability::changes(&before, &data).capacities,
            settings: data.planning_settings,
        })
    }
    pub fn get_day_plan(&mut self, r: DateRequest) -> Result<PlanningSnapshot, AppError> {
        check_date(&r.date)?;
        let today = today()?;
        let (data, epoch, generation) = self.snapshot_shared()?;
        let mut result = snapshot(&data, epoch, generation, &r.date, &today);
        result.migration_disclosure = self.has_legacy_recovery();
        Ok(result)
    }
    pub fn planning_overview(&mut self, mut r: OverviewRequest) -> Result<Overview, AppError> {
        check_date(&r.date)?;
        crate::query::validate_filters(&r.filters)?;
        r.query = r.query.trim_matches(char::is_whitespace).to_string();
        if r.query.chars().count() > 200 {
            return Err(AppError::new("QUERY_TOO_LONG"));
        }
        let cursor = r.cursor.take();
        let hash = database::fingerprint("get_planning_overview", &r)?;
        let date = today()?;
        let (data, epoch, generation) = self.snapshot_shared()?;
        let mut snap = snapshot(&data, epoch.clone(), generation, &r.date, &date);
        snap.migration_disclosure = self.has_legacy_recovery();
        let index = plan_index(&data);
        let key = name_key(&r.query);
        let next_seven = crate::query::next_seven_on(&date);
        let mut tasks = Vec::new();
        for t in &data.tasks {
            let plan = index.get(t.id.as_str()).map(|(p, _)| *p);
            let member = match r.section {
                Section::Carryovers => live_open(t) && plan.is_some_and(|p| p.date < date),
                Section::Deadlines => live_open(t) && t.due_on.as_ref().is_some_and(|d| d <= &date),
                Section::Followups => {
                    live_open(t)
                        && t.work_mode == WorkMode::Waiting
                        && t.follow_up_on.as_ref().is_some_and(|d| d <= &date)
                }
                _ => {
                    plan.is_some_and(|p| p.date == r.date)
                        && match r.section {
                            Section::Unavailable => !live(t),
                            Section::Completed => live(t) && t.status == Status::Done,
                            Section::Waiting => live_open(t) && t.work_mode == WorkMode::Waiting,
                            Section::Ready => live_open(t) && t.work_mode == WorkMode::Active,
                            _ => false,
                        }
                }
            };
            if member
                && crate::query::matches_filters(
                    t,
                    &r.filters,
                    &date,
                    &next_seven,
                    &key,
                    plan.map(|p| p.date.as_str()),
                )
            {
                tasks.push(t);
            }
        }
        let position = |t: &TaskDetail| index.get(t.id.as_str()).map(|(_, i)| *i).unwrap_or(0);
        tasks.sort_by(|a, b| {
            let order = match r.section {
                Section::Deadlines => a.due_on.cmp(&b.due_on),
                Section::Followups => a.follow_up_on.cmp(&b.follow_up_on),
                Section::Carryovers => index
                    .get(a.id.as_str())
                    .map(|(p, _)| &p.date)
                    .cmp(&index.get(b.id.as_str()).map(|(p, _)| &p.date))
                    .then(position(a).cmp(&position(b))),
                _ => position(a).cmp(&position(b)),
            };
            order.then(b.capture_order.cmp(&a.capture_order))
        });
        let offset = self.page_offset(cursor, &hash, &epoch, generation, &date)?;
        let total = tasks.len();
        let rows = tasks
            .into_iter()
            .skip(offset)
            .take(100)
            .map(|t| TaskSummary::with_plan(t, index.get(t.id.as_str()).map(|(p, _)| *p)))
            .collect();
        let next_cursor = self.next_page(total, offset, hash, epoch, generation, date);
        Ok(Overview {
            snapshot: snap,
            section: r.section,
            tasks: rows,
            total,
            next_cursor,
        })
    }
    pub(crate) fn page_offset(
        &self,
        token: Option<String>,
        hash: &[u8],
        epoch: &str,
        generation: i64,
        date: &str,
    ) -> Result<usize, AppError> {
        let Some(token) = token else {
            return Ok(0);
        };
        let c = self
            .cursors
            .get(&token)
            .ok_or_else(|| AppError::new("STALE_QUERY"))?;
        if c.hash != hash
            || c.epoch != epoch
            || c.generation != generation
            || c.date != date
            || c.zone_offset != Local::now().offset().local_minus_utc()
        {
            return Err(AppError::new("STALE_QUERY"));
        }
        Ok(c.offset)
    }
    pub(crate) fn next_page(
        &mut self,
        total: usize,
        offset: usize,
        hash: Vec<u8>,
        epoch: String,
        generation: i64,
        date: String,
    ) -> Option<String> {
        self.cursors.retain(|_, c| {
            c.epoch == epoch
                && c.generation == generation
                && c.date == date
                && c.zone_offset == Local::now().offset().local_minus_utc()
        });
        if offset.saturating_add(100) >= total {
            return None;
        }
        let id = Uuid::new_v4().to_string();
        self.cursors.insert(
            id.clone(),
            Cursor {
                zone_offset: Local::now().offset().local_minus_utc(),
                hash,
                epoch,
                generation,
                date,
                offset: offset + 100,
            },
        );
        Some(id)
    }
    pub fn save_day_plan(&mut self, r: SavePlanRequest) -> Result<MutationAck, AppError> {
        domain::mutate(
            self,
            "save_day_plan",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                change_plan(
                    data,
                    &PlanChange {
                        guards: r.guards.clone(),
                        plans: r.plans.clone(),
                        moves: r.moves.clone(),
                        activations: r.activations.clone(),
                    },
                )
            },
        )
    }
    pub fn set_work_mode(&mut self, r: WorkModeRequest) -> Result<MutationAck, AppError> {
        let mut r = r;
        if r.work_mode == WorkMode::Waiting {
            r.waiting_reason = Some(waiting_reason(r.waiting_reason.as_deref().unwrap_or(""))?);
        }
        domain::mutate(
            self,
            "set_task_work_mode",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                set_mode(data, &r)
            },
        )
    }
    pub fn progress(&mut self, r: ProgressRequest) -> Result<MutationAck, AppError> {
        domain::mutate(
            self,
            "mark_task_progress",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                mark_progress(data, &r.id, r.expected_revision)
            },
        )
    }
    pub fn save_settings(&mut self, r: SettingsRequest) -> Result<MutationAck, AppError> {
        domain::mutate(
            self,
            "save_planning_settings",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                let s = &mut data.planning_settings;
                if s.revision != r.expected_revision {
                    return Err(AppError::new("SETTINGS_CONFLICT"));
                }
                let changed = s.focus_target != r.focus_target
                    || s.wip_limit != r.wip_limit
                    || s.stale_after_days != r.stale_after_days;
                if changed {
                    s.focus_target = r.focus_target;
                    s.wip_limit = r.wip_limit;
                    s.stale_after_days = r.stale_after_days;
                    s.revision = checked_next(s.revision, "REVISION_EXHAUSTED")?;
                    s.updated_at = timestamp();
                }
                s.validate()?;
                Ok(Effect::Settings {
                    revision: s.revision,
                    changed,
                })
            },
        )
    }
}
pub fn read(conn: &Connection, data: &mut Dataset) -> Result<(), AppError> {
    let mut stmt = conn.prepare("SELECT date,budget_minutes,created_at,updated_at,revision FROM day_plans ORDER BY date").map_err(AppError::sql)?;
    data.day_plans = stmt
        .query_map([], |r| {
            Ok(DayPlan {
                date: r.get(0)?,
                budget_minutes: r.get(1)?,
                created_at: r.get(2)?,
                updated_at: r.get(3)?,
                revision: r.get(4)?,
                entries: vec![],
            })
        })
        .map_err(AppError::sql)?
        .collect::<Result<_, _>>()
        .map_err(AppError::sql)?;
    let mut stmt = conn
        .prepare(
            "SELECT task_id,plan_on,position,focus FROM plan_entries ORDER BY plan_on,position",
        )
        .map_err(AppError::sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })
        .map_err(AppError::sql)?;
    let at: HashMap<String, usize> = data
        .day_plans
        .iter()
        .enumerate()
        .map(|(i, p)| (p.date.clone(), i))
        .collect();
    for row in rows {
        let (id, date, pos, focus) = row.map_err(AppError::sql)?;
        let p = at
            .get(&date)
            .and_then(|i| data.day_plans.get_mut(*i))
            .ok_or_else(|| AppError::new("DATABASE_INVALID_DATA"))?;
        if pos != p.entries.len() as i64 || ![0, 1].contains(&focus) {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
        p.entries.push(PlanEntry {
            task_id: id,
            focus: focus == 1,
        });
    }
    let count: i64 = conn
        .query_row("SELECT count(*) FROM planning_settings", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if count != 1 {
        return Err(AppError::new("DATABASE_INVALID_DATA"));
    }
    data.planning_settings = conn.query_row("SELECT focus_target,wip_limit,stale_after_days,revision,updated_at FROM planning_settings WHERE singleton=1", [], |r| Ok(PlanningSettings {
        focus_target: r.get(0)?, wip_limit: r.get(1)?, stale_after_days: r.get(2)?, revision: r.get(3)?, updated_at: r.get(4)?
    })).map_err(AppError::sql)?;
    Ok(())
}
// Rows that change position are parked above every real position (inside the table's CHECK range) while a plan is
// rewritten, so UNIQUE(plan_on, position) never sees two rows at one position mid-update.
const PARKED_POSITION: i64 = 1 << 52;
fn entry_positions(plan: &DayPlan) -> HashMap<&str, (usize, bool)> {
    plan.entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.task_id.as_str(), (i, e.focus)))
        .collect()
}
// First write step: delete rows that leave a plan and park rows that change position. Rows that stay put, including
// every row of a budget-only edit, are never touched, which keeps a typical save to a handful of changed pages.
pub fn clear_changed_entries(
    conn: &Connection,
    before: &Dataset,
    after: &Dataset,
) -> Result<(), AppError> {
    let after_plans: HashMap<&str, &DayPlan> = after
        .day_plans
        .iter()
        .map(|p| (p.date.as_str(), p))
        .collect();
    for p in &before.day_plans {
        let Some(next) = after_plans.get(p.date.as_str()).copied() else {
            conn.execute("DELETE FROM plan_entries WHERE plan_on=?1", [&p.date])
                .map_err(AppError::sql)?;
            continue;
        };
        if next.entries == p.entries {
            continue;
        }
        let target = entry_positions(next);
        for (position, e) in p.entries.iter().enumerate() {
            match target.get(e.task_id.as_str()) {
                None => {
                    conn.execute("DELETE FROM plan_entries WHERE task_id=?1", [&e.task_id])
                        .map_err(AppError::sql)?;
                }
                Some(&(new_position, _)) if new_position != position => {
                    conn.execute(
                        "UPDATE plan_entries SET position=?2 WHERE task_id=?1",
                        params![e.task_id, PARKED_POSITION + position as i64],
                    )
                    .map_err(AppError::sql)?;
                }
                Some(_) => {}
            }
        }
    }
    Ok(())
}
pub fn write(conn: &Connection, before: &Dataset, after: &Dataset) -> Result<(), AppError> {
    let after_dates: HashSet<&str> = after.day_plans.iter().map(|p| p.date.as_str()).collect();
    for p in &before.day_plans {
        if !after_dates.contains(p.date.as_str()) {
            conn.execute("DELETE FROM day_plans WHERE date=?1", [&p.date])
                .map_err(AppError::sql)?;
        }
    }
    let before_plans: HashMap<&str, &DayPlan> = before
        .day_plans
        .iter()
        .map(|p| (p.date.as_str(), p))
        .collect();
    for p in &after.day_plans {
        let previous = before_plans.get(p.date.as_str()).copied();
        if previous.is_some_and(|v| v == p) {
            continue;
        }
        conn.execute("INSERT INTO day_plans VALUES(?1,?2,?3,?4,?5) ON CONFLICT(date) DO UPDATE SET budget_minutes=excluded.budget_minutes,created_at=excluded.created_at,updated_at=excluded.updated_at,revision=excluded.revision",
            params![p.date,p.budget_minutes,p.created_at,p.updated_at,p.revision]).map_err(AppError::sql)?;
        if previous.is_some_and(|v| v.entries == p.entries) {
            continue;
        }
        let old = previous.map(entry_positions).unwrap_or_default();
        for (position, e) in p.entries.iter().enumerate() {
            match old.get(e.task_id.as_str()) {
                None => {
                    conn.execute(
                        "INSERT INTO plan_entries VALUES(?1,?2,?3,?4)",
                        params![e.task_id, p.date, position as i64, e.focus],
                    )
                    .map_err(AppError::sql)?;
                }
                Some(&(old_position, old_focus))
                    if old_position != position || old_focus != e.focus =>
                {
                    conn.execute(
                        "UPDATE plan_entries SET position=?2, focus=?3 WHERE task_id=?1",
                        params![e.task_id, position as i64, e.focus],
                    )
                    .map_err(AppError::sql)?;
                }
                Some(_) => {}
            }
        }
    }
    let s = &after.planning_settings;
    conn.execute("INSERT INTO planning_settings VALUES(1,?1,?2,?3,?4,?5) ON CONFLICT(singleton) DO UPDATE SET focus_target=excluded.focus_target,wip_limit=excluded.wip_limit,stale_after_days=excluded.stale_after_days,revision=excluded.revision,updated_at=excluded.updated_at",
        params![s.focus_target,s.wip_limit,s.stale_after_days,s.revision,s.updated_at]).map_err(AppError::sql)?;
    Ok(())
}
