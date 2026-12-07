use crate::{
    database, domain,
    error::AppError,
    model::*,
    planning::*,
    query::TaskSummary,
    storage::Storage,
    task::{timestamp, validate_id},
};
use chrono::{DateTime, Local, NaiveDate};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub const TABLES: &[(&str, &str)] = &[
    (
        "review_runs",
        "CREATE TABLE review_runs (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('daily','weekly')), anchor_on TEXT NOT NULL, step INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('open','finished','abandoned')), request_epoch TEXT NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), CHECK((kind = 'daily' AND step BETWEEN 0 AND 3) OR (kind = 'weekly' AND step BETWEEN 0 AND 5)), CHECK((state = 'open' AND closed_at IS NULL) OR (state <> 'open' AND closed_at IS NOT NULL))) STRICT",
    ),
    (
        "review_marks",
        "CREATE TABLE review_marks (run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE RESTRICT, step INTEGER NOT NULL CHECK(step BETWEEN 0 AND 5), entity_kind TEXT NOT NULL CHECK(entity_kind IN ('task','project')), entity_id TEXT NOT NULL, signature BLOB NOT NULL CHECK(length(signature) = 32), outcome TEXT NOT NULL CHECK(outcome IN ('keep','clarify','defer','archive','complete','resolve_waiting','activate','plan','progress','review_project')), reviewed_at TEXT NOT NULL, PRIMARY KEY(run_id, step, entity_kind, entity_id)) STRICT",
    ),
    (
        "review_open_kind",
        "CREATE UNIQUE INDEX review_open_kind ON review_runs(kind) WHERE state = 'open'",
    ),
];
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ReviewKind {
    Daily,
    Weekly,
}
impl ReviewKind {
    pub fn steps(&self) -> usize {
        if *self == Self::Daily { 4 } else { 6 }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    Open,
    Finished,
    Abandoned,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewRun {
    pub id: String,
    pub kind: ReviewKind,
    pub anchor_on: String,
    pub step: usize,
    pub state: RunState,
    pub request_epoch: String,
    pub started_at: String,
    pub updated_at: String,
    #[serde(deserialize_with = "required_option")]
    pub closed_at: Option<String>,
    pub revision: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Task,
    Project,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReviewMark {
    pub run_id: String,
    pub step: usize,
    pub entity_kind: EntityKind,
    pub entity_id: String,
    pub signature: Vec<u8>,
    pub outcome: String,
    pub reviewed_at: String,
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReviewState {
    pub runs: Vec<ReviewRun>,
    pub marks: Vec<ReviewMark>,
}
impl ReviewState {
    pub fn validate(&self) -> Result<(), AppError> {
        let invalid = || AppError::new("DATABASE_INVALID_DATA");
        let mut ids = HashSet::new();
        for run in &self.runs {
            validate_id(&run.id)?;
            validate_id(&run.request_epoch)?;
            if !ids.insert(&run.id)
                || !valid_date(&run.anchor_on)
                || run.step >= run.kind.steps()
                || !valid_time(&run.started_at)
                || !valid_time(&run.updated_at)
                || !(1..=MAX_SAFE).contains(&run.revision)
                || (run.state == RunState::Open) != run.closed_at.is_none()
                || run.closed_at.as_ref().is_some_and(|t| !valid_time(t))
            {
                return Err(invalid());
            }
        }
        for kind in [ReviewKind::Daily, ReviewKind::Weekly] {
            if self
                .runs
                .iter()
                .filter(|r| r.kind == kind && r.state == RunState::Open)
                .count()
                > 1
                || self
                    .runs
                    .iter()
                    .filter(|r| r.kind == kind && r.state != RunState::Open)
                    .count()
                    > 1
            {
                return Err(invalid());
            }
        }
        let mut marks = HashSet::new();
        for mark in &self.marks {
            validate_id(&mark.entity_id)?;
            let run = self
                .runs
                .iter()
                .find(|r| r.id == mark.run_id)
                .ok_or_else(invalid)?;
            if mark.step >= run.kind.steps()
                || mark.signature.len() != 32
                || !valid_time(&mark.reviewed_at)
                || (mark.entity_kind == EntityKind::Project
                    && !(run.kind == ReviewKind::Weekly && mark.step == 3))
                || ![
                    "keep",
                    "clarify",
                    "defer",
                    "archive",
                    "complete",
                    "resolve_waiting",
                    "activate",
                    "plan",
                    "progress",
                    "review_project",
                ]
                .contains(&mark.outcome.as_str())
                || !marks.insert((
                    &mark.run_id,
                    mark.step,
                    format!("{:?}", mark.entity_kind),
                    &mark.entity_id,
                ))
            {
                return Err(invalid());
            }
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewGuard {
    pub run_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub kind: ReviewKind,
    pub anchor_on: String,
    #[serde(deserialize_with = "required_option")]
    pub prior_run: Option<ReviewGuard>,
    pub confirm_restart: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdvanceRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub run_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub step: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FinishRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub run_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub confirm_remaining: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "choice", rename_all = "snake_case", deny_unknown_fields)]
pub enum DeferAction {
    #[serde(rename_all = "camelCase")]
    Someday {
        confirm_stop_work: bool,
        confirm_unplan: bool,
        #[serde(deserialize_with = "required_option")]
        plan_guard: Option<PlanGuard>,
    },
    #[serde(rename_all = "camelCase")]
    FollowUp {
        #[serde(deserialize_with = "required_option")]
        follow_up_on: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Unplan { plan_guard: PlanGuard },
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReviewAction {
    Keep,
    #[serde(rename_all = "camelCase")]
    Clarify {
        task: EditableTask,
        complete_remaining_subtasks: bool,
        reopen_for_checklist: bool,
        confirm_stop_work: bool,
        confirm_unplan: bool,
        plan_guard: Option<PlanGuard>,
    },
    Defer {
        #[serde(flatten)]
        choice: DeferAction,
    },
    Archive,
    #[serde(rename_all = "camelCase")]
    Complete {
        complete_remaining_subtasks: bool,
    },
    ResolveWaiting,
    Activate,
    Plan {
        change: PlanChange,
    },
    Progress,
    ReviewProject,
}
impl<'de> Deserialize<'de> for ReviewAction {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        fn take<T: serde::de::DeserializeOwned>(
            map: &mut serde_json::Map<String, serde_json::Value>,
            key: &str,
        ) -> Result<T, String> {
            serde_json::from_value(
                map.remove(key)
                    .ok_or_else(|| format!("missing field {key}"))?,
            )
            .map_err(|e| e.to_string())
        }
        fn decode(value: serde_json::Value) -> Result<ReviewAction, String> {
            let mut fields = value
                .as_object()
                .cloned()
                .ok_or("expected an action object")?;
            let kind: String = take(&mut fields, "kind")?;
            if kind == "defer" {
                return serde_json::from_value(serde_json::Value::Object(fields))
                    .map(|choice| ReviewAction::Defer { choice })
                    .map_err(|e| e.to_string());
            }
            let result = match kind.as_str() {
                "keep" => ReviewAction::Keep,
                "archive" => ReviewAction::Archive,
                "resolve_waiting" => ReviewAction::ResolveWaiting,
                "activate" => ReviewAction::Activate,
                "progress" => ReviewAction::Progress,
                "review_project" => ReviewAction::ReviewProject,
                "complete" => ReviewAction::Complete {
                    complete_remaining_subtasks: take(&mut fields, "completeRemainingSubtasks")?,
                },
                "plan" => ReviewAction::Plan {
                    change: take(&mut fields, "change")?,
                },
                "clarify" => ReviewAction::Clarify {
                    task: take(&mut fields, "task")?,
                    complete_remaining_subtasks: take(&mut fields, "completeRemainingSubtasks")?,
                    reopen_for_checklist: take(&mut fields, "reopenForChecklist")?,
                    confirm_stop_work: take(&mut fields, "confirmStopWork")?,
                    confirm_unplan: take(&mut fields, "confirmUnplan")?,
                    plan_guard: take(&mut fields, "planGuard")?,
                },
                _ => return Err("unknown review action".into()),
            };
            if !fields.is_empty() {
                return Err("unknown review action fields".into());
            }
            Ok(result)
        }
        decode(serde_json::Value::deserialize(d)?).map_err(serde::de::Error::custom)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionRequest {
    pub operation_id: String,
    pub request_epoch: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    pub run_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_revision: i64,
    pub step: usize,
    pub entity_kind: EntityKind,
    pub entity_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_entity_revision: i64,
    pub signature: String,
    pub action: ReviewAction,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewRequest {
    pub run_id: String,
    pub step: usize,
    pub query: String,
    #[serde(deserialize_with = "required_option")]
    pub cursor: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reason {
    pub kind: String,
    pub label: String,
    pub date: Option<String>,
    pub age_days: Option<i64>,
    pub threshold: Option<i64>,
    pub clock_warning: bool,
}
fn reason(kind: &str, label: &str, date: Option<String>) -> Reason {
    Reason {
        kind: kind.into(),
        label: label.into(),
        date,
        age_days: None,
        threshold: None,
        clock_warning: false,
    }
}
pub fn progress_age(time: &str, today: &str) -> Result<(String, i64, bool), AppError> {
    let date = DateTime::parse_from_rfc3339(time)
        .map_err(|_| AppError::new("DATE_EVALUATION_FAILED"))?
        .with_timezone(&Local)
        .date_naive()
        .max(NaiveDate::from_ymd_opt(1, 1, 1).unwrap())
        .min(NaiveDate::from_ymd_opt(9999, 12, 31).unwrap());
    let today = NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map_err(|_| AppError::new("DATE_EVALUATION_FAILED"))?;
    let age = today.signed_duration_since(date).num_days();
    Ok((
        date.format("%Y-%m-%d").to_string(),
        age.max(0),
        age < 0 || time > timestamp().as_str(),
    ))
}
fn task_reasons(
    data: &Dataset,
    run: &ReviewRun,
    step: usize,
    t: &TaskDetail,
    today: &str,
    plan: Option<&DayPlan>,
) -> Result<Vec<Reason>, AppError> {
    if !live_open(t) {
        return Ok(vec![]);
    }
    let mut reasons = Vec::new();
    match (&run.kind, step) {
        (ReviewKind::Daily, 0) => {
            if let Some(p) = plan.filter(|p| p.date.as_str() < today) {
                reasons.push(reason(
                    "carryover",
                    "Unfinished on an earlier plan",
                    Some(p.date.clone()),
                ));
            }
        }
        (ReviewKind::Daily, 1) | (ReviewKind::Weekly, 1) => {
            if let Some(d) = t.due_on.as_ref().filter(|d| d.as_str() <= today) {
                reasons.push(reason(
                    "deadline",
                    if d.as_str() < today {
                        "Overdue deadline"
                    } else {
                        "Deadline today"
                    },
                    Some(d.clone()),
                ));
            }
            if run.kind == ReviewKind::Daily {
                if let Some(d) = t
                    .follow_up_on
                    .as_ref()
                    .filter(|d| t.work_mode == WorkMode::Waiting && d.as_str() <= today)
                {
                    reasons.push(reason(
                        "followup",
                        "Follow-up due; not a deadline",
                        Some(d.clone()),
                    ));
                }
            } else if data.planning_settings.stale_after_days > 0
                && t.work_mode != WorkMode::Someday
            {
                let (d, age, clock) = progress_age(&t.last_progress_at, today)?;
                if age >= data.planning_settings.stale_after_days {
                    reasons.push(Reason {
                        kind: "stale".into(),
                        label: format!(
                            "No progress recorded for {age} days; threshold {} days",
                            data.planning_settings.stale_after_days
                        ),
                        date: Some(d),
                        age_days: Some(age),
                        threshold: Some(data.planning_settings.stale_after_days),
                        clock_warning: clock,
                    });
                }
            }
        }
        (ReviewKind::Weekly, 0) if t.work_mode == WorkMode::Active && t.project_id.is_none() => {
            reasons.push(reason("inbox", "Active Inbox task", None))
        }
        (ReviewKind::Weekly, 2) if t.work_mode == WorkMode::Waiting => reasons.push(reason(
            "waiting",
            "Waiting; review the blocker and follow-up",
            t.follow_up_on.clone(),
        )),
        (ReviewKind::Weekly, 4) if t.work_mode == WorkMode::Someday => reasons.push(reason(
            "someday",
            "Deferred work; real deadlines are retained",
            t.due_on.clone(),
        )),
        (ReviewKind::Daily, 2) | (ReviewKind::Weekly, 5) => {
            if let Some(p) = plan.filter(|p| p.date == run.anchor_on) {
                reasons.push(reason(
                    "planned",
                    "Explicitly selected; inspect focus and capacity",
                    Some(p.date.clone()),
                ));
            }
        }
        _ => {}
    }
    if !reasons.is_empty() {
        let (date, age, clock) = progress_age(&t.last_progress_at, today)?;
        if clock {
            reasons.push(Reason{kind:"clock".into(),label:"Recorded progress is ahead of the device clock; age is clamped, no dates are rewritten".into(),
                date:Some(date),age_days:Some(age),threshold:None,clock_warning:true});
        }
    }
    Ok(reasons)
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub entity_kind: EntityKind,
    pub entity_id: String,
    pub revision: i64,
    pub signature: String,
    pub task: Option<TaskSummary>,
    pub project: Option<NamedEntity>,
    pub reasons: Vec<Reason>,
    pub changed_since_reviewed: bool,
}
fn signature(
    data: &Dataset,
    run: &ReviewRun,
    step: usize,
    kind: &EntityKind,
    id: &str,
    today: &str,
) -> Result<Vec<u8>, AppError> {
    if *kind == EntityKind::Task {
        let t = data
            .tasks
            .iter()
            .find(|t| t.id == id)
            .ok_or_else(|| AppError::new("TASK_NOT_FOUND"))?;
        let p = assignment(data, id);
        task_signature(
            t,
            p.and_then(|p| {
                p.entries
                    .iter()
                    .position(|e| e.task_id == id)
                    .map(|i| (p, i))
            }),
            &task_reasons(data, run, step, t, today, p)?,
        )
    } else {
        let p = data
            .projects
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| AppError::new("ENTITY_NOT_FOUND"))?;
        let mut active: Vec<_> = data
            .tasks
            .iter()
            .filter(|t| {
                t.project_id.as_deref() == Some(id)
                    && live_open(t)
                    && t.work_mode == WorkMode::Active
            })
            .map(|t| &t.id)
            .collect();
        active.sort();
        database::fingerprint("review_project", &(&p.id, &p.name, active))
    }
}
fn task_signature(
    t: &TaskDetail,
    plan: Option<(&DayPlan, usize)>,
    reasons: &[Reason],
) -> Result<Vec<u8>, AppError> {
    let p = plan.map(|(p, i)| (&p.date, Some(i), p.entries.get(i).map(|e| e.focus)));
    database::fingerprint(
        "review_task",
        &(
            t.editable(),
            &t.created_at,
            &t.completed_at,
            &t.archived_at,
            &t.trashed_at,
            &t.last_progress_at,
            p,
            reasons,
        ),
    )
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
struct Entry<'a> {
    kind: EntityKind,
    id: String,
    revision: i64,
    task: Option<&'a TaskDetail>,
    plan: Option<(&'a DayPlan, usize)>,
    project: Option<NamedEntity>,
    reasons: Vec<Reason>,
}
type PlanIndex<'a> = HashMap<&'a str, (&'a DayPlan, usize)>;
// Candidate membership without signatures, summaries or ordering, so stats passes stay cheap at 10,000 tasks.
fn entries<'a>(
    data: &'a Dataset,
    run: &ReviewRun,
    step: usize,
    today: &str,
    index: &PlanIndex<'a>,
) -> Result<Vec<Entry<'a>>, AppError> {
    let mut out = Vec::new();
    if run.kind == ReviewKind::Weekly && step == 3 {
        for p in catalog(data)
            .projects
            .into_iter()
            .filter(|p| p.actionable_tasks == 0)
        {
            out.push(Entry {
                kind: EntityKind::Project,
                id: p.id.clone(),
                revision: p.revision,
                task: None,
                plan: None,
                project: Some(p),
                reasons: vec![reason(
                    "missing_next_action",
                    "No live actionable next action",
                    None,
                )],
            });
        }
    } else {
        for t in &data.tasks {
            let p = index.get(t.id.as_str()).copied();
            let reasons = task_reasons(data, run, step, t, today, p.map(|(p, _)| p))?;
            if reasons.is_empty() {
                continue;
            }
            out.push(Entry {
                kind: EntityKind::Task,
                id: t.id.clone(),
                revision: t.revision,
                task: Some(t),
                plan: p,
                project: None,
                reasons,
            });
        }
    }
    Ok(out)
}
fn entry_signature(
    data: &Dataset,
    run: &ReviewRun,
    step: usize,
    e: &Entry,
    today: &str,
) -> Result<Vec<u8>, AppError> {
    match e.task {
        Some(t) => task_signature(t, e.plan, &e.reasons),
        None => signature(data, run, step, &EntityKind::Project, &e.id, today),
    }
}
fn materialize(
    data: &Dataset,
    run: &ReviewRun,
    step: usize,
    e: Entry,
    changed: bool,
    today: &str,
) -> Result<Candidate, AppError> {
    let sig = entry_signature(data, run, step, &e, today)?;
    Ok(Candidate {
        entity_kind: e.kind,
        entity_id: e.id,
        revision: e.revision,
        signature: hex(&sig),
        task: e
            .task
            .map(|t| TaskSummary::with_plan(t, e.plan.map(|(p, _)| p))),
        project: e.project,
        reasons: e.reasons,
        changed_since_reviewed: changed,
    })
}
fn sort_entries(list: &mut [(Entry, bool)], run: &ReviewRun, step: usize, index: &PlanIndex) {
    let position = |id: &str| index.get(id).map(|(_, pos)| *pos).unwrap_or(usize::MAX);
    fn primary_date<'e>(e: &'e Entry) -> Option<&'e str> {
        e.reasons
            .iter()
            .filter(|r| r.kind != "clock")
            .filter_map(|r| r.date.as_deref())
            .min()
    }
    list.sort_by(|(a, _), (b, _)| {
        let primary = match (&run.kind, step) {
            (ReviewKind::Weekly, 3) => {
                let an = a
                    .project
                    .as_ref()
                    .map(|p| name_key(&p.name))
                    .unwrap_or_default();
                let bn = b
                    .project
                    .as_ref()
                    .map(|p| name_key(&p.name))
                    .unwrap_or_default();
                an.cmp(&bn)
            }
            (ReviewKind::Daily, 0) => {
                let ad = primary_date(a);
                let bd = primary_date(b);
                ad.is_none()
                    .cmp(&bd.is_none())
                    .then(ad.cmp(&bd))
                    .then(position(&a.id).cmp(&position(&b.id)))
            }
            (ReviewKind::Daily, 2) | (ReviewKind::Weekly, 5) => {
                position(&a.id).cmp(&position(&b.id))
            }
            _ => {
                let ad = primary_date(a);
                let bd = primary_date(b);
                ad.is_none().cmp(&bd.is_none()).then(ad.cmp(&bd))
            }
        };
        primary
            .then_with(|| {
                b.task
                    .map(|t| t.capture_order)
                    .cmp(&a.task.map(|t| t.capture_order))
            })
            .then(a.id.cmp(&b.id))
    });
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCounts {
    pub total: usize,
    pub reviewed: usize,
    pub remaining: usize,
}
fn remaining(
    data: &Dataset,
    run: &ReviewRun,
    today: &str,
) -> Result<(Vec<ReviewCounts>, usize), AppError> {
    let stats = review_stats(data, run, today, None)?;
    Ok((stats.steps, stats.remaining_entities))
}
struct QueueSnapshot<'a> {
    steps: Vec<ReviewCounts>,
    remaining_entities: usize,
    candidates: Vec<(Entry<'a>, bool)>,
}
fn review_stats<'a>(
    data: &'a Dataset,
    run: &ReviewRun,
    today: &str,
    selected: Option<usize>,
) -> Result<QueueSnapshot<'a>, AppError> {
    let mut steps = Vec::new();
    let mut remaining = HashSet::new();
    let mut selected_candidates = Vec::new();
    let index = plan_index(data);
    let marks: HashMap<_, _> = data
        .reviews
        .marks
        .iter()
        .filter(|m| m.run_id == run.id)
        .map(|m| {
            (
                (
                    m.step,
                    m.entity_kind == EntityKind::Task,
                    m.entity_id.as_str(),
                ),
                m.signature.as_slice(),
            )
        })
        .collect();
    for step in 0..run.kind.steps() {
        let list = entries(data, run, step, today, &index)?;
        let mut counts = ReviewCounts {
            total: list.len(),
            ..Default::default()
        };
        let mut open = Vec::new();
        for e in list {
            let is_task = e.kind == EntityKind::Task;
            let mark = marks.get(&(step, is_task, e.id.as_str())).copied();
            let reviewed = match mark {
                Some(sig) => entry_signature(data, run, step, &e, today)? == sig,
                None => false,
            };
            if reviewed {
                counts.reviewed += 1;
            } else {
                counts.remaining += 1;
                remaining.insert((is_task, e.id.clone()));
                if selected == Some(step) {
                    open.push((e, mark.is_some()));
                }
            }
        }
        if selected == Some(step) {
            sort_entries(&mut open, run, step, &index);
            selected_candidates = open;
        }
        steps.push(counts);
    }
    Ok(QueueSnapshot {
        steps,
        remaining_entities: remaining.len(),
        candidates: selected_candidates,
    })
}
fn run_mut<'a>(
    data: &'a mut Dataset,
    id: &str,
    revision: i64,
) -> Result<&'a mut ReviewRun, AppError> {
    validate_id(id)?;
    let run = data
        .reviews
        .runs
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| AppError::new("REVIEW_CONFLICT"))?;
    if run.revision != revision || run.state != RunState::Open {
        return Err(AppError::new("REVIEW_CONFLICT"));
    }
    Ok(run)
}
fn prune(data: &mut Dataset, kind: &ReviewKind, keep: &str) {
    data.reviews
        .runs
        .retain(|r| r.kind != *kind || r.state == RunState::Open || r.id == keep);
    let ids: HashSet<_> = data.reviews.runs.iter().map(|r| r.id.clone()).collect();
    data.reviews.marks.retain(|m| ids.contains(&m.run_id));
}
fn effect(data: &Dataset, run: &ReviewRun, date: &str, changed: bool) -> Result<Effect, AppError> {
    Ok(Effect::Review {
        run_id: run.id.clone(),
        revision: run.revision,
        state: run.state.clone(),
        remaining_entities: remaining(data, run, date)?.1,
        changed,
    })
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPage {
    pub epoch: String,
    pub generation: i64,
    pub local_date: String,
    pub settings: PlanningSettings,
    pub run: ReviewRun,
    pub step: usize,
    pub counts: ReviewCounts,
    pub steps: Vec<ReviewCounts>,
    pub remaining_entities: usize,
    pub no_longer_available: usize,
    pub candidates: Vec<Candidate>,
    pub total: usize,
    pub next_cursor: Option<String>,
    pub acknowledged_entities: usize,
    pub planning: PlanningSnapshot,
}
impl Storage {
    pub fn start_review(&mut self, r: StartRequest) -> Result<MutationAck, AppError> {
        check_date(&r.anchor_on)?;
        domain::mutate(
            self,
            "start_review",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                if let Some(old) = data
                    .reviews
                    .runs
                    .iter()
                    .find(|v| v.kind == r.kind && v.state == RunState::Open)
                    .cloned()
                {
                    if !r.confirm_restart
                        || r.prior_run.as_ref().is_none_or(|g| {
                            g.run_id != old.id || g.expected_revision != old.revision
                        })
                    {
                        return Err(AppError::new("REVIEW_CONFLICT"));
                    }
                    let run = run_mut(data, &old.id, old.revision)?;
                    run.state = RunState::Abandoned;
                    run.closed_at = Some(timestamp());
                    run.updated_at = timestamp();
                    run.revision = checked_next(run.revision, "REVISION_EXHAUSTED")?;
                    prune(data, &r.kind, &old.id);
                } else if r.prior_run.is_some() {
                    return Err(AppError::new("REVIEW_CONFLICT"));
                }
                let now = timestamp();
                let run = ReviewRun {
                    id: Uuid::new_v4().to_string(),
                    kind: r.kind.clone(),
                    anchor_on: r.anchor_on.clone(),
                    step: 0,
                    state: RunState::Open,
                    request_epoch: r.request_epoch.clone(),
                    started_at: now.clone(),
                    updated_at: now,
                    closed_at: None,
                    revision: 1,
                };
                data.reviews.runs.push(run.clone());
                effect(data, &run, &today()?, true)
            },
        )
    }
    pub fn get_review(&mut self, mut r: ReviewRequest) -> Result<ReviewPage, AppError> {
        validate_id(&r.run_id)?;
        r.query = r.query.trim_matches(char::is_whitespace).to_string();
        if r.query.chars().count() > 200 {
            return Err(AppError::new("QUERY_TOO_LONG"));
        }
        let cursor = r.cursor.take();
        let hash = database::fingerprint("get_review", &r)?;
        let date = today()?;
        let (data, epoch, generation) = self.snapshot_shared()?;
        let run = data
            .reviews
            .runs
            .iter()
            .find(|v| v.id == r.run_id)
            .ok_or_else(|| AppError::new("REVIEW_CONFLICT"))?
            .clone();
        if r.step >= run.kind.steps() {
            return Err(AppError::new("REVIEW_CONFLICT"));
        }
        let stats = review_stats(&data, &run, &date, Some(r.step))?;
        let (steps, remaining_entities) = (stats.steps, stats.remaining_entities);
        let counts = steps[r.step].clone();
        let key = name_key(&r.query);
        let mut list = Vec::new();
        let tasks: HashMap<_, _> = data.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
        let projects: HashSet<_> = data.projects.iter().map(|p| p.id.as_str()).collect();
        for (c, changed) in stats.candidates {
            let matches = if key.is_empty() {
                true
            } else if let Some(t) = c.task {
                name_key(&t.title).contains(&key) || name_key(&t.notes).contains(&key)
            } else {
                c.project
                    .as_ref()
                    .is_some_and(|p| name_key(&p.name).contains(&key))
            };
            if matches {
                list.push((c, changed));
            }
        }
        let no_longer_available = data
            .reviews
            .marks
            .iter()
            .filter(|m| {
                m.run_id == run.id
                    && match m.entity_kind {
                        EntityKind::Task => !tasks.contains_key(m.entity_id.as_str()),
                        EntityKind::Project => !projects.contains(m.entity_id.as_str()),
                    }
            })
            .map(|m| (&m.entity_id, format!("{:?}", m.entity_kind)))
            .collect::<HashSet<_>>()
            .len();
        let offset = self.page_offset(cursor, &hash, &epoch, generation, &date)?;
        let total = list.len();
        let candidates = list
            .into_iter()
            .skip(offset)
            .take(100)
            .map(|(e, changed)| materialize(&data, &run, r.step, e, changed, &date))
            .collect::<Result<Vec<_>, _>>()?;
        let next_cursor =
            self.next_page(total, offset, hash, epoch.clone(), generation, date.clone());
        let mut planning = snapshot(&data, epoch.clone(), generation, &run.anchor_on, &date);
        planning.migration_disclosure = self.has_legacy_recovery();
        let acknowledged_entities = data
            .reviews
            .marks
            .iter()
            .filter(|m| m.run_id == run.id)
            .map(|m| (m.entity_kind == EntityKind::Task, m.entity_id.as_str()))
            .collect::<HashSet<_>>()
            .len();
        Ok(ReviewPage {
            epoch,
            generation,
            local_date: date,
            settings: data.planning_settings.clone(),
            run,
            step: r.step,
            counts,
            steps,
            remaining_entities,
            no_longer_available,
            candidates,
            total,
            next_cursor,
            acknowledged_entities,
            planning,
        })
    }
    pub fn advance_review(&mut self, r: AdvanceRequest) -> Result<MutationAck, AppError> {
        domain::mutate(
            self,
            "advance_review",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                let run = run_mut(data, &r.run_id, r.expected_revision)?;
                if r.step >= run.kind.steps() {
                    return Err(AppError::new("REVIEW_CONFLICT"));
                }
                let changed = run.step != r.step;
                if changed {
                    run.step = r.step;
                    run.updated_at = timestamp();
                    run.revision = checked_next(run.revision, "REVISION_EXHAUSTED")?;
                }
                let run = run.clone();
                effect(data, &run, &today()?, changed)
            },
        )
    }
    pub fn finish_review(&mut self, r: FinishRequest) -> Result<MutationAck, AppError> {
        domain::mutate(
            self,
            "finish_review",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                let run = run_mut(data, &r.run_id, r.expected_revision)?.clone();
                let date = today()?;
                if remaining(data, &run, &date)?.1 > 0 && !r.confirm_remaining {
                    return Err(AppError::new("REVIEW_REMAINING_CONFIRMATION_REQUIRED"));
                }
                let run = run_mut(data, &r.run_id, r.expected_revision)?;
                run.state = RunState::Finished;
                run.closed_at = Some(timestamp());
                run.updated_at = timestamp();
                run.revision = checked_next(run.revision, "REVISION_EXHAUSTED")?;
                let run = run.clone();
                prune(data, &run.kind, &run.id);
                effect(data, &run, &date, true)
            },
        )
    }
    pub fn review_action(&mut self, mut r: ActionRequest) -> Result<MutationAck, AppError> {
        if let ReviewAction::Clarify { task, .. } = &mut r.action {
            task.normalize()?;
        }
        domain::mutate(
            self,
            "apply_review_action",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                check_generation(r.expected_generation, generation)?;
                let run = run_mut(data, &r.run_id, r.expected_revision)?.clone();
                let date = today()?;
                if run.step != r.step {
                    return Err(AppError::new("REVIEW_CONFLICT"));
                }
                let (current_signature, current_revision) = {
                    let index = plan_index(data);
                    let list = entries(data, &run, r.step, &date, &index)?;
                    let entry = list
                        .iter()
                        .find(|e| e.kind == r.entity_kind && e.id == r.entity_id)
                        .ok_or_else(|| AppError::new("REVIEW_CANDIDATE_CHANGED"))?;
                    (
                        hex(&entry_signature(data, &run, r.step, entry, &date)?),
                        entry.revision,
                    )
                };
                if current_signature != r.signature
                    || current_revision != r.expected_entity_revision
                {
                    return Err(AppError::new("REVIEW_CANDIDATE_CHANGED"));
                }
                let before = data.tasks.iter().find(|t| t.id == r.entity_id).cloned();
                let outcome = apply_action(data, &r)?;
                if let Some(old) = before {
                    let t = data.tasks.iter_mut().find(|t| t.id == old.id).unwrap();
                    t.last_reviewed_at = Some(timestamp());
                    t.updated_at = timestamp();
                    t.revision = checked_next(old.revision, "REVISION_EXHAUSTED")?;
                }
                let sig = signature(data, &run, r.step, &r.entity_kind, &r.entity_id, &date)?;
                data.reviews.marks.retain(|m| {
                    !(m.run_id == run.id
                        && m.step == r.step
                        && m.entity_kind == r.entity_kind
                        && m.entity_id == r.entity_id)
                });
                data.reviews.marks.push(ReviewMark {
                    run_id: run.id.clone(),
                    step: r.step,
                    entity_kind: r.entity_kind.clone(),
                    entity_id: r.entity_id.clone(),
                    signature: sig,
                    outcome: outcome.into(),
                    reviewed_at: timestamp(),
                });
                let run = run_mut(data, &r.run_id, r.expected_revision)?;
                run.revision = checked_next(run.revision, "REVISION_EXHAUSTED")?;
                run.updated_at = timestamp();
                let run = run.clone();
                effect(data, &run, &date, true)
            },
        )
    }
}
fn apply_action(data: &mut Dataset, r: &ActionRequest) -> Result<&'static str, AppError> {
    if r.entity_kind == EntityKind::Project {
        return if matches!(r.action, ReviewAction::ReviewProject | ReviewAction::Keep) {
            Ok("review_project")
        } else {
            Err(AppError::new("REVIEW_CANDIDATE_CHANGED"))
        };
    }
    let old = domain::task_mut(data, &r.entity_id, r.expected_entity_revision, false)?.clone();
    let mode =
        |data: &mut Dataset, work_mode, reason, follow, stop, unplan, g: Option<PlanGuard>| {
            set_mode(
                data,
                &WorkModeRequest {
                    operation_id: r.operation_id.clone(),
                    request_epoch: r.request_epoch.clone(),
                    expected_generation: r.expected_generation,
                    id: old.id.clone(),
                    expected_revision: old.revision,
                    work_mode,
                    waiting_reason: reason,
                    follow_up_on: follow,
                    confirm_stop_work: stop,
                    confirm_unplan: unplan,
                    plan_guard: g,
                },
            )
        };
    match &r.action {
        ReviewAction::Keep => Ok("keep"),
        ReviewAction::ReviewProject => Err(AppError::new("REVIEW_CANDIDATE_CHANGED")),
        ReviewAction::Clarify {
            task,
            complete_remaining_subtasks,
            reopen_for_checklist,
            confirm_stop_work,
            confirm_unplan,
            plan_guard,
        } => {
            domain::apply_update(
                data,
                &UpdateRequest {
                    operation_id: r.operation_id.clone(),
                    request_epoch: r.request_epoch.clone(),
                    id: old.id,
                    expected_revision: old.revision,
                    expected_catalog_generation: r.expected_generation,
                    task: task.clone(),
                    complete_remaining_subtasks: *complete_remaining_subtasks,
                    reopen_for_checklist: *reopen_for_checklist,
                    confirm_stop_work: *confirm_stop_work,
                    confirm_unplan: *confirm_unplan,
                    plan_guard: plan_guard.clone(),
                },
            )?;
            Ok("clarify")
        }
        ReviewAction::Defer { choice } => {
            match choice {
                DeferAction::Someday {
                    confirm_stop_work,
                    confirm_unplan,
                    plan_guard,
                } => {
                    mode(
                        data,
                        WorkMode::Someday,
                        None,
                        None,
                        *confirm_stop_work,
                        *confirm_unplan,
                        plan_guard.clone(),
                    )?;
                }
                DeferAction::FollowUp { follow_up_on } => {
                    if old.work_mode != WorkMode::Waiting {
                        return Err(AppError::new("WAITING_REASON_REQUIRED"));
                    }
                    mode(
                        data,
                        WorkMode::Waiting,
                        old.waiting_reason.clone(),
                        follow_up_on.clone(),
                        false,
                        false,
                        None,
                    )?;
                }
                DeferAction::Unplan { plan_guard } => {
                    guard(data, plan_guard)?;
                    remove_assignment(data, &old.id, &plan_guard.date)?;
                }
            }
            Ok("defer")
        }
        ReviewAction::ResolveWaiting => {
            if old.work_mode != WorkMode::Waiting {
                return Err(AppError::new("REVIEW_CANDIDATE_CHANGED"));
            }
            mode(data, WorkMode::Active, None, None, false, false, None)?;
            Ok("resolve_waiting")
        }
        ReviewAction::Activate => {
            if old.work_mode != WorkMode::Someday {
                return Err(AppError::new("REVIEW_CANDIDATE_CHANGED"));
            }
            mode(data, WorkMode::Active, None, None, false, false, None)?;
            Ok("activate")
        }
        ReviewAction::Progress => {
            mark_progress(data, &old.id, old.revision)?;
            Ok("progress")
        }
        ReviewAction::Plan { change } => {
            let reserved = assignment(data, &old.id);
            if !change.plans.iter().any(|p| {
                p.entries.iter().any(|e| e.task_id == old.id)
                    || reserved.is_some_and(|old| old.date == p.date)
            }) {
                return Err(AppError::new("PLAN_SOURCE_REQUIRED"));
            }
            change_plan(data, change)?;
            Ok("plan")
        }
        ReviewAction::Archive => {
            let t = domain::task_mut(data, &old.id, old.revision, false)?;
            t.archived_at = Some(timestamp());
            domain::finish_task(t, old)?;
            Ok("archive")
        }
        ReviewAction::Complete {
            complete_remaining_subtasks,
        } => {
            let t = domain::task_mut(data, &old.id, old.revision, false)?;
            let mut e = t.editable();
            e.status = Status::Done;
            domain::completion(&mut e, &old, *complete_remaining_subtasks, false)?;
            t.set_editable(e);
            t.completed_at = Some(timestamp());
            domain::finish_task(t, old)?;
            Ok("complete")
        }
    }
}
pub fn read(conn: &Connection, data: &mut Dataset) -> Result<(), AppError> {
    let mut s=conn.prepare("SELECT id,kind,anchor_on,step,state,request_epoch,started_at,updated_at,closed_at,revision FROM review_runs ORDER BY started_at,id").map_err(AppError::sql)?;
    let rows = s
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, u32>(3)? as usize,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, i64>(9)?,
            ))
        })
        .map_err(AppError::sql)?;
    for row in rows {
        let (
            id,
            kind,
            anchor_on,
            step,
            state,
            request_epoch,
            started_at,
            updated_at,
            closed_at,
            revision,
        ) = row.map_err(AppError::sql)?;
        data.reviews.runs.push(ReviewRun {
            id,
            kind: match kind.as_str() {
                "daily" => ReviewKind::Daily,
                "weekly" => ReviewKind::Weekly,
                _ => return Err(AppError::new("DATABASE_INVALID_DATA")),
            },
            anchor_on,
            step,
            state: match state.as_str() {
                "open" => RunState::Open,
                "finished" => RunState::Finished,
                "abandoned" => RunState::Abandoned,
                _ => return Err(AppError::new("DATABASE_INVALID_DATA")),
            },
            request_epoch,
            started_at,
            updated_at,
            closed_at,
            revision,
        });
    }
    let mut s=conn.prepare("SELECT run_id,step,entity_kind,entity_id,signature,outcome,reviewed_at FROM review_marks ORDER BY run_id,step,entity_kind,entity_id").map_err(AppError::sql)?;
    let rows = s
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, u32>(1)? as usize,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Vec<u8>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })
        .map_err(AppError::sql)?;
    for row in rows {
        let (run_id, step, kind, entity_id, signature, outcome, reviewed_at) =
            row.map_err(AppError::sql)?;
        data.reviews.marks.push(ReviewMark {
            run_id,
            step,
            entity_kind: match kind.as_str() {
                "task" => EntityKind::Task,
                "project" => EntityKind::Project,
                _ => return Err(AppError::new("DATABASE_INVALID_DATA")),
            },
            entity_id,
            signature,
            outcome,
            reviewed_at,
        });
    }
    Ok(())
}
pub fn write(conn: &Connection, before: &Dataset, after: &Dataset) -> Result<(), AppError> {
    if before.reviews == after.reviews {
        return Ok(());
    }
    conn.execute_batch("DELETE FROM review_marks; DELETE FROM review_runs;")
        .map_err(AppError::sql)?;
    for r in &after.reviews.runs {
        conn.execute(
            "INSERT INTO review_runs VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                r.id,
                if r.kind == ReviewKind::Daily {
                    "daily"
                } else {
                    "weekly"
                },
                r.anchor_on,
                r.step as i64,
                match r.state {
                    RunState::Open => "open",
                    RunState::Finished => "finished",
                    RunState::Abandoned => "abandoned",
                },
                r.request_epoch,
                r.started_at,
                r.updated_at,
                r.closed_at,
                r.revision
            ],
        )
        .map_err(AppError::sql)?;
    }
    for m in &after.reviews.marks {
        conn.execute(
            "INSERT INTO review_marks VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![
                m.run_id,
                m.step as i64,
                if m.entity_kind == EntityKind::Task {
                    "task"
                } else {
                    "project"
                },
                m.entity_id,
                m.signature,
                m.outcome,
                m.reviewed_at
            ],
        )
        .map_err(AppError::sql)?;
    }
    Ok(())
}
