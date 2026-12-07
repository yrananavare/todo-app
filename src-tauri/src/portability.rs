use crate::{
    backup::{Choice, Conflict, Resolutions},
    error::AppError,
    model::*,
    planning::*,
    task::{timestamp, validate_id},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanChoice {
    KeepLocal,
    UseBackup,
    Edit,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanResolution {
    pub date: String,
    pub choice: PlanChoice,
    #[serde(deserialize_with = "required_option")]
    pub plan: Option<PlanVector>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssignmentResolution {
    pub task_id: String,
    #[serde(deserialize_with = "required_option")]
    pub date: Option<String>,
    pub activate: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanningConflict {
    #[serde(rename_all = "camelCase")]
    Plan {
        local: Box<DayPlan>,
        incoming: Box<DayPlan>,
        local_capacity: Capacity,
        incoming_capacity: Capacity,
        titles: BTreeMap<String, String>,
    },
    Settings {
        local: PlanningSettings,
        incoming: PlanningSettings,
    },
    #[serde(rename_all = "camelCase")]
    Assignment {
        dates: Vec<String>,
        work_mode: WorkMode,
        started: bool,
    },
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlanChanges {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub kept_local: usize,
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssignmentChanges {
    pub added: usize,
    pub moved: usize,
    pub removed: usize,
    pub focus_changed: usize,
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlanningChanges {
    pub plans: PlanChanges,
    pub assignments: AssignmentChanges,
    pub settings_changed: bool,
    pub before_reservations: usize,
    pub after_reservations: usize,
    pub before_unknown: usize,
    pub after_unknown: usize,
    pub capacities: Vec<CapacityChange>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapacityChange {
    pub date: String,
    pub before: Option<Capacity>,
    pub after: Option<Capacity>,
}
pub fn same_plan(a: &DayPlan, b: &DayPlan) -> bool {
    a.budget_minutes == b.budget_minutes && a.entries == b.entries
}
fn same_settings(a: &PlanningSettings, b: &PlanningSettings) -> bool {
    a.focus_target == b.focus_target
        && a.wip_limit == b.wip_limit
        && a.stale_after_days == b.stale_after_days
}
fn conflict(kind: &str, id: &str, name: &str, reason: &str, detail: PlanningConflict) -> Conflict {
    Conflict {
        kind: kind.into(),
        id: id.into(),
        local_id: None,
        local_name: None,
        incoming_name: name.into(),
        title: None,
        reason: reason.into(),
        restores_trashed: false,
        local_task: None,
        incoming_task: None,
        local_group: None,
        incoming_group: None,
        planning: Some(detail),
    }
}
pub fn merge_planning(
    before: &Dataset,
    incoming: &Dataset,
    after: &mut Dataset,
    r: &Resolutions,
    version: i64,
    conflicts: &mut Vec<Conflict>,
) -> Result<(), AppError> {
    let invalid = || AppError::new("IMPORT_RESOLUTION_INVALID");
    let mut used = HashSet::new();
    let before_plans: HashMap<&str, &DayPlan> = before
        .day_plans
        .iter()
        .map(|p| (p.date.as_str(), p))
        .collect();
    if version == 1 {
        if !r.plans.is_empty() || r.settings.is_some() {
            return Err(invalid());
        }
    } else {
        let incoming_dates: HashSet<&str> =
            incoming.day_plans.iter().map(|p| p.date.as_str()).collect();
        for choice in &r.plans {
            check_date(&choice.date)?;
            if !used.insert(choice.date.clone()) || !incoming_dates.contains(choice.date.as_str()) {
                return Err(invalid());
            }
        }
        used.clear();
        let choices: HashMap<&str, &PlanResolution> =
            r.plans.iter().map(|c| (c.date.as_str(), c)).collect();
        let mut after_at: HashMap<String, usize> = after
            .day_plans
            .iter()
            .enumerate()
            .map(|(i, p)| (p.date.clone(), i))
            .collect();
        let before_tasks = task_index(before);
        let incoming_tasks = task_index(incoming);
        for p in &incoming.day_plans {
            if let Some(&local) = before_plans.get(p.date.as_str()) {
                if same_plan(local, p) {
                    continue;
                }
                let Some(&choice) = choices.get(p.date.as_str()) else {
                    conflicts.push(conflict(
                        "plan",
                        &p.date,
                        &p.date,
                        "plan_content",
                        PlanningConflict::Plan {
                            local: Box::new(local.clone()),
                            incoming: Box::new(p.clone()),
                            local_capacity: capacity_in(
                                &before_tasks,
                                &local.entries,
                                local.budget_minutes,
                            ),
                            incoming_capacity: capacity_in(
                                &incoming_tasks,
                                &p.entries,
                                p.budget_minutes,
                            ),
                            titles: local
                                .entries
                                .iter()
                                .chain(&p.entries)
                                .filter_map(|e| {
                                    before_tasks
                                        .get(e.task_id.as_str())
                                        .or_else(|| incoming_tasks.get(e.task_id.as_str()))
                                        .map(|t| (e.task_id.clone(), t.title.clone()))
                                })
                                .collect(),
                        },
                    ));
                    continue;
                };
                used.insert(choice.date.clone());
                let chosen = match choice.choice {
                    PlanChoice::KeepLocal => {
                        if choice.plan.is_some() {
                            return Err(invalid());
                        }
                        local.clone()
                    }
                    PlanChoice::UseBackup => {
                        if choice.plan.is_some() {
                            return Err(invalid());
                        }
                        p.clone()
                    }
                    PlanChoice::Edit => {
                        let edit = choice.plan.as_ref().ok_or_else(invalid)?;
                        if edit.date != p.date
                            || edit
                                .budget_minutes
                                .is_some_and(|n| !(0..=1440).contains(&n))
                        {
                            return Err(invalid());
                        }
                        DayPlan {
                            date: p.date.clone(),
                            entries: edit.entries.clone(),
                            budget_minutes: edit.budget_minutes,
                            created_at: local.created_at.clone(),
                            updated_at: local.updated_at.clone(),
                            revision: local.revision,
                        }
                    }
                };
                let at = *after_at.get(p.date.as_str()).ok_or_else(invalid)?;
                after.day_plans[at] = chosen;
            } else {
                after_at.insert(p.date.clone(), after.day_plans.len());
                after.day_plans.push(p.clone());
            }
        }
        if used.len() != r.plans.len() {
            return Err(invalid());
        }
        if same_settings(&before.planning_settings, &incoming.planning_settings) {
            if r.settings.is_some() {
                return Err(invalid());
            }
        } else {
            match r.settings {
                Some(Choice::KeepLocal) => {}
                Some(Choice::UseBackup) => {
                    after.planning_settings = incoming.planning_settings.clone()
                }
                Some(_) => return Err(invalid()),
                None => conflicts.push(conflict(
                    "settings",
                    "planning",
                    "Planning settings",
                    "settings_content",
                    PlanningConflict::Settings {
                        local: before.planning_settings.clone(),
                        incoming: incoming.planning_settings.clone(),
                    },
                )),
            }
        }
    }
    if !conflicts.is_empty() {
        // Dependent assignment choices cannot authorize changes before their plan choices settle.
        if !r.assignments.is_empty() {
            return Err(invalid());
        }
        return Ok(());
    }
    let mut assigned: BTreeMap<String, Vec<String>> = BTreeMap::new();
    {
        let known: HashSet<&str> = after.tasks.iter().map(|t| t.id.as_str()).collect();
        for p in &after.day_plans {
            let mut ids = HashSet::new();
            for e in &p.entries {
                validate_id(&e.task_id)?;
                if !ids.insert(&e.task_id) || !known.contains(e.task_id.as_str()) {
                    return Err(invalid());
                }
                assigned
                    .entry(e.task_id.clone())
                    .or_default()
                    .push(p.date.clone());
            }
        }
    }
    let mut needed = HashSet::new();
    for t in &after.tasks {
        let dates = assigned.get(&t.id).cloned().unwrap_or_default();
        if dates.len() > 1
            || (t.work_mode == WorkMode::Someday
                && (!dates.is_empty() || t.status == Status::InProgress))
        {
            needed.insert(t.id.clone());
            if !r.assignments.iter().any(|c| c.task_id == t.id) {
                conflicts.push(conflict(
                    "assignment",
                    &t.id,
                    &t.title,
                    "assignment_or_mode",
                    PlanningConflict::Assignment {
                        dates,
                        work_mode: t.work_mode.clone(),
                        started: t.status == Status::InProgress,
                    },
                ));
            }
        }
    }
    used.clear();
    for c in &r.assignments {
        validate_id(&c.task_id)?;
        if !needed.contains(&c.task_id) || !used.insert(c.task_id.clone()) {
            return Err(invalid());
        }
        let dates = assigned.get(&c.task_id).cloned().unwrap_or_default();
        if c.date.as_ref().is_some_and(|d| !dates.contains(d)) {
            return Err(invalid());
        }
        let t = after
            .tasks
            .iter_mut()
            .find(|t| t.id == c.task_id)
            .ok_or_else(invalid)?;
        if c.activate {
            if t.work_mode != WorkMode::Someday {
                return Err(invalid());
            }
            t.work_mode = WorkMode::Active;
            if let Some(old) = before.tasks.iter().find(|b| b.id == t.id) {
                t.revision = checked_next(old.revision, "REVISION_EXHAUSTED")?;
            } else {
                t.revision = checked_next(t.revision, "REVISION_EXHAUSTED")?;
            }
            t.updated_at = timestamp();
        }
        if t.work_mode == WorkMode::Someday && (c.date.is_some() || t.status == Status::InProgress)
        {
            return Err(invalid());
        }
        for p in &mut after.day_plans {
            if Some(&p.date) != c.date.as_ref() {
                p.entries.retain(|e| e.task_id != c.task_id);
            }
        }
    }
    let now = timestamp();
    for p in &mut after.day_plans {
        if let Some(&old) = before_plans.get(p.date.as_str()) {
            if same_plan(old, p) {
                *p = old.clone();
            } else {
                p.created_at = old.created_at.clone();
                p.updated_at = now.clone();
                p.revision = checked_next(old.revision, "REVISION_EXHAUSTED")?;
            }
        }
    }
    let s = &mut after.planning_settings;
    if same_settings(&before.planning_settings, s) {
        *s = before.planning_settings.clone();
    } else {
        s.updated_at = now;
        s.revision = checked_next(before.planning_settings.revision, "REVISION_EXHAUSTED")?;
    }
    Ok(())
}
pub fn changes(before: &Dataset, after: &Dataset) -> PlanningChanges {
    let mut out = PlanningChanges::default();
    let before_plans: HashMap<&str, &DayPlan> = before
        .day_plans
        .iter()
        .map(|p| (p.date.as_str(), p))
        .collect();
    let after_plans: HashMap<&str, &DayPlan> = after
        .day_plans
        .iter()
        .map(|p| (p.date.as_str(), p))
        .collect();
    for p in &after.day_plans {
        match before_plans.get(p.date.as_str()) {
            None => out.plans.added += 1,
            Some(old) if same_plan(old, p) => out.plans.unchanged += 1,
            Some(_) => out.plans.updated += 1,
        }
    }
    let assignments = |d: &Dataset| {
        d.day_plans
            .iter()
            .flat_map(|p| {
                p.entries
                    .iter()
                    .map(move |e| (e.task_id.clone(), (p.date.clone(), e.focus)))
            })
            .collect::<BTreeMap<_, _>>()
    };
    let a = assignments(before);
    let b = assignments(after);
    for (id, (date, focus)) in &b {
        match a.get(id) {
            None => out.assignments.added += 1,
            Some((old, f)) => {
                out.assignments.moved += usize::from(old != date);
                out.assignments.focus_changed += usize::from(f != focus);
            }
        }
    }
    out.assignments.removed = a.keys().filter(|id| !b.contains_key(*id)).count();
    out.settings_changed = !same_settings(&before.planning_settings, &after.planning_settings);
    out.before_reservations = a.len();
    out.after_reservations = b.len();
    out.before_unknown = before
        .tasks
        .iter()
        .filter(|t| a.contains_key(&t.id) && t.estimate_minutes.is_none())
        .count();
    out.after_unknown = after
        .tasks
        .iter()
        .filter(|t| b.contains_key(&t.id) && t.estimate_minutes.is_none())
        .count();
    let dates: std::collections::BTreeSet<_> = before
        .day_plans
        .iter()
        .chain(&after.day_plans)
        .map(|p| p.date.clone())
        .collect();
    let before_tasks = task_index(before);
    let after_tasks = task_index(after);
    for date in dates {
        let a = before_plans
            .get(date.as_str())
            .map(|p| capacity_in(&before_tasks, &p.entries, p.budget_minutes));
        let b = after_plans
            .get(date.as_str())
            .map(|p| capacity_in(&after_tasks, &p.entries, p.budget_minutes));
        if a != b {
            out.capacities.push(CapacityChange {
                date,
                before: a,
                after: b,
            });
        }
    }
    out
}
