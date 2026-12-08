use crate::{database, error::AppError, model::*, storage::Storage, task::validate_id};
use chrono::{Days, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum View {
    Inbox,
    All,
    Upcoming,
    Project,
    Completed,
    Archived,
    Trash,
    Waiting,
    Someday,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
    Newest,
    Oldest,
    Due,
    Importance,
    Title,
    FollowUp,
    Progress,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Due {
    #[default]
    Any,
    None,
    Overdue,
    Past,
    Today,
    Future,
    NextSeven,
    Later,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Planned {
    #[default]
    Any,
    Unplanned,
    BeforeToday,
    Today,
    AfterToday,
    OnDate {
        date: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum FollowUp {
    #[default]
    Any,
    Due,
    Future,
    None,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filters {
    pub statuses: Vec<Status>,
    pub importances: Vec<Importance>,
    pub project_ids: Vec<String>,
    pub no_project: bool,
    pub tag_ids: Vec<String>,
    pub due: Due,
    #[serde(default)]
    pub work_modes: Vec<WorkMode>,
    #[serde(default)]
    pub planned: Planned,
    #[serde(default)]
    pub follow_up: FollowUp,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueryRequest {
    pub view: View,
    #[serde(deserialize_with = "required_option")]
    pub project_id: Option<String>,
    pub query: String,
    pub filters: Filters,
    pub sort: Sort,
    #[serde(deserialize_with = "required_option")]
    pub cursor: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowseRequest {
    pub query: QueryRequest,
    #[serde(deserialize_with = "required_option")]
    pub detail_id: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct BrowseResponse {
    pub page: Page,
    pub catalog: CatalogResponse,
    pub detail: Option<TaskView>,
    pub planning: BrowsePlanning,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowsePlanning {
    pub settings: crate::planning::PlanningSettings,
    pub wip: crate::planning::Wip,
    pub review_runs: Vec<crate::review::ReviewRun>,
    pub migration_disclosure: bool,
}
#[derive(Clone)]
pub(crate) struct Cursor {
    pub hash: Vec<u8>,
    pub epoch: String,
    pub generation: i64,
    pub date: String,
    pub zone_offset: i32,
    pub offset: usize,
}
#[derive(Debug, Serialize, Default)]
pub struct ViewTotals {
    pub inbox: usize,
    pub all: usize,
    pub upcoming: usize,
    pub completed: usize,
    pub archived: usize,
    pub trash: usize,
    pub waiting: usize,
    pub someday: usize,
    pub projects: BTreeMap<String, usize>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    pub id: String,
    pub capture_order: i64,
    pub title: String,
    pub status: Status,
    pub importance: Importance,
    pub due_on: Option<String>,
    pub project_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
    pub archived_at: Option<String>,
    pub trashed_at: Option<String>,
    pub revision: i64,
    pub subtask_count: usize,
    pub completed_subtask_count: usize,
    pub work_mode: WorkMode,
    pub waiting_reason: Option<String>,
    pub follow_up_on: Option<String>,
    pub estimate_minutes: Option<i64>,
    pub last_progress_at: String,
    pub last_reviewed_at: Option<String>,
    pub planned_on: Option<String>,
    pub plan_revision: Option<i64>,
}
impl From<&TaskDetail> for TaskSummary {
    fn from(t: &TaskDetail) -> Self {
        Self {
            id: t.id.clone(),
            capture_order: t.capture_order,
            title: t.title.clone(),
            status: t.status.clone(),
            importance: t.importance.clone(),
            due_on: t.due_on.clone(),
            project_id: t.project_id.clone(),
            tag_ids: t.tag_ids.clone(),
            created_at: t.created_at.clone(),
            updated_at: t.updated_at.clone(),
            completed_at: t.completed_at.clone(),
            archived_at: t.archived_at.clone(),
            trashed_at: t.trashed_at.clone(),
            revision: t.revision,
            subtask_count: t.subtasks.len(),
            completed_subtask_count: t.subtasks.iter().filter(|s| s.completed).count(),
            work_mode: t.work_mode.clone(),
            waiting_reason: t.waiting_reason.clone(),
            follow_up_on: t.follow_up_on.clone(),
            estimate_minutes: t.estimate_minutes,
            last_progress_at: t.last_progress_at.clone(),
            last_reviewed_at: t.last_reviewed_at.clone(),
            planned_on: None,
            plan_revision: None,
        }
    }
}
impl TaskSummary {
    pub fn with_plan(t: &TaskDetail, plan: Option<&crate::planning::DayPlan>) -> Self {
        let mut summary = Self::from(t);
        if let Some(plan) = plan {
            summary.planned_on = Some(plan.date.clone());
            summary.plan_revision = Some(plan.revision);
        }
        summary
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub epoch: String,
    pub generation: i64,
    pub local_date: String,
    pub tasks: Vec<TaskSummary>,
    pub total: usize,
    pub view_totals: ViewTotals,
    pub next_cursor: Option<String>,
}
fn live(t: &TaskDetail) -> bool {
    t.archived_at.is_none() && t.trashed_at.is_none()
}
fn member(t: &TaskDetail, view: &View, project: Option<&str>) -> bool {
    match view {
        View::Inbox => {
            live(t)
                && t.status != Status::Done
                && t.project_id.is_none()
                && t.work_mode == WorkMode::Active
        }
        View::All => live(t),
        View::Upcoming => live(t) && t.status != Status::Done && t.due_on.is_some(),
        View::Project => live(t) && t.project_id.as_deref() == project,
        View::Completed => live(t) && t.status == Status::Done,
        View::Archived => t.archived_at.is_some() && t.trashed_at.is_none(),
        View::Trash => t.trashed_at.is_some(),
        View::Waiting => live(t) && t.status != Status::Done && t.work_mode == WorkMode::Waiting,
        View::Someday => live(t) && t.status != Status::Done && t.work_mode == WorkMode::Someday,
    }
}
pub fn validate_filters(f: &Filters) -> Result<(), AppError> {
    for id in f.project_ids.iter().chain(&f.tag_ids) {
        validate_id(id)?;
    }
    if let Planned::OnDate { date } = &f.planned {
        crate::planning::check_date(date)?;
    }
    Ok(())
}
pub fn next_seven_on(date: &str) -> String {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.checked_add_days(Days::new(7)))
        .unwrap_or_else(|| NaiveDate::from_ymd_opt(9999, 12, 31).unwrap())
        .min(NaiveDate::from_ymd_opt(9999, 12, 31).unwrap())
        .format("%Y-%m-%d")
        .to_string()
}
pub fn matches_filters(
    t: &TaskDetail,
    f: &Filters,
    date: &str,
    next_seven: &str,
    key: &str,
    planned: Option<&str>,
) -> bool {
    (f.statuses.is_empty() || f.statuses.contains(&t.status))
        && (f.work_modes.is_empty() || f.work_modes.contains(&t.work_mode))
        && match &f.planned {
            Planned::Any => true,
            Planned::Unplanned => planned.is_none(),
            Planned::BeforeToday => planned.is_some_and(|d| d < date),
            Planned::Today => planned == Some(date),
            Planned::AfterToday => planned.is_some_and(|d| d > date),
            Planned::OnDate { date } => planned == Some(date.as_str()),
        }
        && match f.follow_up {
            FollowUp::Any => true,
            FollowUp::None => t.follow_up_on.is_none(),
            FollowUp::Due => {
                live(t)
                    && t.status != Status::Done
                    && t.work_mode == WorkMode::Waiting
                    && t.follow_up_on.as_deref().is_some_and(|d| d <= date)
            }
            FollowUp::Future => {
                live(t)
                    && t.status != Status::Done
                    && t.work_mode == WorkMode::Waiting
                    && t.follow_up_on.as_deref().is_some_and(|d| d > date)
            }
        }
        && (f.importances.is_empty() || f.importances.contains(&t.importance))
        && ((f.project_ids.is_empty() && !f.no_project)
            || t.project_id
                .as_ref()
                .is_some_and(|id| f.project_ids.contains(id))
            || (f.no_project && t.project_id.is_none()))
        && (f.tag_ids.is_empty() || t.tag_ids.iter().any(|id| f.tag_ids.contains(id)))
        && match f.due {
            Due::Any => true,
            Due::None => t.due_on.is_none(),
            Due::Overdue => {
                live(t) && t.status != Status::Done && t.due_on.as_deref().is_some_and(|d| d < date)
            }
            Due::Past => t.due_on.as_deref().is_some_and(|d| d < date),
            Due::Today => t.due_on.as_deref() == Some(date),
            Due::Future => t.due_on.as_deref().is_some_and(|d| d > date),
            Due::NextSeven => t
                .due_on
                .as_deref()
                .is_some_and(|d| d > date && d <= next_seven),
            Due::Later => t.due_on.as_deref().is_some_and(|d| d > next_seven),
        }
        && (key.is_empty() || name_key(&t.title).contains(key) || name_key(&t.notes).contains(key))
}
fn importance(t: &TaskDetail) -> u8 {
    match t.importance {
        Importance::High => 0,
        Importance::Medium => 1,
        Importance::Low => 2,
        Importance::None => 3,
    }
}
fn due_cmp(a: &TaskDetail, b: &TaskDetail) -> std::cmp::Ordering {
    a.due_on
        .is_none()
        .cmp(&b.due_on.is_none())
        .then(a.due_on.cmp(&b.due_on))
}
impl Storage {
    pub fn browse(&mut self, r: BrowseRequest) -> Result<BrowseResponse, AppError> {
        if let Some(id) = &r.detail_id {
            validate_id(id)?;
        }
        let snapshot = self.snapshot_shared()?;
        let groups = catalog(&snapshot.0);
        let detail = r
            .detail_id
            .map(|id| {
                snapshot
                    .0
                    .tasks
                    .iter()
                    .find(|t| t.id == id)
                    .map(|t| TaskView::of(t, &snapshot.0))
                    .ok_or_else(|| AppError::new("TASK_NOT_FOUND"))
            })
            .transpose()?;
        let catalog = CatalogResponse {
            epoch: snapshot.1.clone(),
            generation: snapshot.2,
            projects: groups.projects,
            tags: groups.tags,
        };
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        let planning = BrowsePlanning {
            settings: snapshot.0.planning_settings.clone(),
            wip: crate::planning::wip(&snapshot.0),
            review_runs: snapshot.0.reviews.runs.clone(),
            migration_disclosure: self.has_legacy_recovery(),
        };
        let page = self.query_with_snapshot(r.query, date, Some(snapshot))?;
        Ok(BrowseResponse {
            page,
            catalog,
            detail,
            planning,
        })
    }
    pub fn query(&mut self, r: QueryRequest) -> Result<Page, AppError> {
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        self.query_on(r, date)
    }
    pub(crate) fn query_on(&mut self, r: QueryRequest, date: String) -> Result<Page, AppError> {
        self.query_with_snapshot(r, date, None)
    }
    fn query_with_snapshot(
        &mut self,
        mut r: QueryRequest,
        date: String,
        snapshot: Option<(std::sync::Arc<Dataset>, String, i64)>,
    ) -> Result<Page, AppError> {
        if !valid_date(&date) || NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() {
            return Err(AppError::new("DATE_EVALUATION_FAILED"));
        }
        validate_filters(&r.filters)?;
        r.query = r.query.trim_matches(char::is_whitespace).to_string();
        if r.query.chars().count() > 200 {
            return Err(AppError::field("QUERY_TOO_LONG", "query"));
        }
        if let Some(id) = &r.project_id {
            validate_id(id)?;
        }
        for id in r.filters.project_ids.iter().chain(&r.filters.tag_ids) {
            validate_id(id)?;
        }
        if r.view == View::Project && r.project_id.is_none() {
            return Err(AppError::field("REFERENCE_MISSING", "projectId"));
        }
        let old_cursor = r.cursor.take();
        let hash = database::fingerprint("query_tasks", &r)?;
        let (data, epoch, generation) = match snapshot {
            Some(snapshot) => snapshot,
            None => self.snapshot_shared()?,
        };
        let offset = if let Some(id) = old_cursor {
            let c = self
                .cursors
                .get(&id)
                .ok_or_else(|| AppError::new("STALE_QUERY"))?;
            if c.hash != hash
                || c.epoch != epoch
                || c.generation != generation
                || c.date != date
                || c.zone_offset != Local::now().offset().local_minus_utc()
            {
                return Err(AppError::new("STALE_QUERY"));
            }
            c.offset
        } else {
            0
        };
        let mut totals = ViewTotals::default();
        for p in &data.projects {
            totals.projects.insert(p.id.clone(), 0);
        }
        for t in &data.tasks {
            totals.inbox += usize::from(member(t, &View::Inbox, None));
            totals.all += usize::from(live(t));
            totals.upcoming += usize::from(member(t, &View::Upcoming, None));
            totals.completed += usize::from(member(t, &View::Completed, None));
            totals.archived += usize::from(member(t, &View::Archived, None));
            totals.trash += usize::from(member(t, &View::Trash, None));
            totals.waiting += usize::from(member(t, &View::Waiting, None));
            totals.someday += usize::from(member(t, &View::Someday, None));
            if live(t)
                && let Some(id) = &t.project_id
            {
                *totals
                    .projects
                    .get_mut(id)
                    .ok_or_else(|| AppError::new("DATABASE_INVALID_DATA"))? += 1;
            }
        }
        let key = name_key(&r.query);
        let next_seven = next_seven_on(&date);
        let plan_index = crate::planning::plan_index(&data);
        let mut matches: Vec<_> = data
            .tasks
            .iter()
            .filter(|t| {
                member(t, &r.view, r.project_id.as_deref())
                    && matches_filters(
                        t,
                        &r.filters,
                        &date,
                        &next_seven,
                        &key,
                        plan_index.get(t.id.as_str()).map(|(p, _)| p.date.as_str()),
                    )
            })
            .collect();
        matches.sort_by(|a, b| {
            let primary = if r.view == View::Upcoming {
                due_cmp(a, b)
            } else if r.view == View::Waiting {
                a.follow_up_on
                    .is_none()
                    .cmp(&b.follow_up_on.is_none())
                    .then(a.follow_up_on.cmp(&b.follow_up_on))
            } else {
                match r.sort {
                    Sort::Newest => b.capture_order.cmp(&a.capture_order),
                    Sort::Oldest => a.capture_order.cmp(&b.capture_order),
                    Sort::Due => due_cmp(a, b),
                    Sort::Importance => importance(a).cmp(&importance(b)).then(due_cmp(a, b)),
                    Sort::Title => name_key(&a.title).cmp(&name_key(&b.title)),
                    Sort::FollowUp => a
                        .follow_up_on
                        .is_none()
                        .cmp(&b.follow_up_on.is_none())
                        .then(a.follow_up_on.cmp(&b.follow_up_on)),
                    Sort::Progress => a.last_progress_at.cmp(&b.last_progress_at),
                }
            };
            primary.then(b.capture_order.cmp(&a.capture_order))
        });
        let total = matches.len();
        let tasks = matches
            .iter()
            .skip(offset)
            .take(100)
            .map(|t| TaskSummary::with_plan(t, plan_index.get(t.id.as_str()).map(|(p, _)| *p)))
            .collect();
        // Drop invalidated cursors, but preserve page tokens for safe repeated reads of this snapshot.
        self.cursors.retain(|_, c| {
            c.epoch == epoch
                && c.generation == generation
                && c.date == date
                && c.zone_offset == Local::now().offset().local_minus_utc()
        });
        let next_cursor = if offset.saturating_add(100) < total {
            let id = Uuid::new_v4().to_string();
            self.cursors.insert(
                id.clone(),
                Cursor {
                    zone_offset: Local::now().offset().local_minus_utc(),
                    hash,
                    epoch: epoch.clone(),
                    generation,
                    date: date.clone(),
                    offset: offset + 100,
                },
            );
            Some(id)
        } else {
            None
        };
        Ok(Page {
            epoch,
            generation,
            local_date: date,
            tasks,
            total,
            view_totals: totals,
            next_cursor,
        })
    }
}
