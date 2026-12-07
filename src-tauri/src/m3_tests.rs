use crate::{
    backup::*, database, model::*, planning::*, portability::*, query::*, review::*,
    storage::Storage, task::timestamp,
};
use chrono::{Days, Local, SecondsFormat, TimeZone, Utc};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::HashSet;
use tempfile::TempDir;
use uuid::Uuid;

fn id() -> String {
    Uuid::new_v4().to_string()
}
fn fixture() -> (TempDir, Storage) {
    let dir = tempfile::tempdir_in(".").unwrap();
    let mut store = Storage::new(dir.path().join("data").join("cue.sqlite3"));
    store.catalog().unwrap();
    (dir, store)
}
fn capture(s: &mut Storage, title: &str) -> TaskDetail {
    let r = CreateRequest {
        operation_id: id(),
        request_epoch: s.catalog().unwrap().epoch,
        title: title.into(),
    };
    s.create_v2(r.clone()).unwrap();
    s.detail(r.operation_id).unwrap().task.task
}
fn edit(s: &mut Storage, t: &TaskDetail, task: EditableTask) -> UpdateRequest {
    let c = s.catalog().unwrap();
    UpdateRequest {
        operation_id: id(),
        request_epoch: c.epoch,
        id: t.id.clone(),
        expected_revision: t.revision,
        expected_catalog_generation: c.generation,
        task,
        complete_remaining_subtasks: false,
        reopen_for_checklist: false,
        confirm_stop_work: false,
        confirm_unplan: false,
        plan_guard: None,
    }
}
fn seed(s: &mut Storage, data: Dataset) {
    data.validate().unwrap();
    let before = s.snapshot().unwrap().0;
    let conn = s.backdoor();
    database::transaction(conn, || database::write_diff(conn, &before, &data)).unwrap();
}
fn task(n: usize) -> TaskDetail {
    TaskDetail::capture(
        format!("00000000-0000-4000-8000-{n:012x}"),
        format!("Task {n}"),
        n as i64,
    )
}
fn plan(date: &str, entries: Vec<PlanEntry>, budget: Option<i64>) -> DayPlan {
    DayPlan {
        date: date.into(),
        entries,
        budget_minutes: budget,
        created_at: timestamp(),
        updated_at: timestamp(),
        revision: 1,
    }
}
fn entry(t: &TaskDetail, focus: bool) -> PlanEntry {
    PlanEntry {
        task_id: t.id.clone(),
        focus,
    }
}
fn save(
    s: &mut Storage,
    date: &str,
    entries: Vec<PlanEntry>,
    budget: Option<i64>,
) -> SavePlanRequest {
    let snap = s.get_day_plan(DateRequest { date: date.into() }).unwrap();
    SavePlanRequest {
        operation_id: id(),
        request_epoch: snap.epoch,
        expected_generation: snap.generation,
        guards: vec![PlanGuard {
            date: date.into(),
            expected_revision: snap.plan.revision,
        }],
        plans: vec![PlanVector {
            date: date.into(),
            entries,
            budget_minutes: budget,
        }],
        moves: vec![],
        activations: vec![],
    }
}
fn preview(
    s: &mut Storage,
    data: Dataset,
    mode: Mode,
    resolutions: Resolutions,
) -> (String, ImportPreview) {
    let token = match s
        .select_bytes(serialize(data).unwrap().1, "M3 fixture".into())
        .unwrap()
    {
        SelectionResult::Selected { token, .. } => token,
        _ => unreachable!(),
    };
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode,
            resolutions,
        })
        .unwrap();
    (token, p)
}
fn apply(p: &ImportPreview) -> ApplyRequest {
    ApplyRequest {
        operation_id: id(),
        request_epoch: p.epoch.clone(),
        expected_generation: p.generation,
        plan_id: p.plan_id.clone(),
        replace_confirmation: if p.mode == Mode::Replace {
            Some("REPLACE".into())
        } else {
            None
        },
    }
}
fn start(s: &mut Storage, kind: ReviewKind) -> ReviewPage {
    let c = s.catalog().unwrap();
    let ack = s
        .start_review(StartRequest {
            operation_id: id(),
            request_epoch: c.epoch,
            expected_generation: c.generation,
            kind,
            anchor_on: today().unwrap(),
            prior_run: None,
            confirm_restart: false,
        })
        .unwrap();
    let Effect::Review { run_id, .. } = ack.effect else {
        panic!()
    };
    s.get_review(ReviewRequest {
        run_id,
        step: 0,
        query: String::new(),
        cursor: None,
    })
    .unwrap()
}
fn action(p: &ReviewPage, c: &Candidate, action: ReviewAction) -> ActionRequest {
    ActionRequest {
        operation_id: id(),
        request_epoch: p.epoch.clone(),
        expected_generation: p.generation,
        run_id: p.run.id.clone(),
        expected_revision: p.run.revision,
        step: p.step,
        entity_kind: c.entity_kind.clone(),
        entity_id: c.entity_id.clone(),
        expected_entity_revision: c.revision,
        signature: c.signature.clone(),
        action,
    }
}
fn read_review(s: &mut Storage, p: &ReviewPage, step: usize) -> ReviewPage {
    s.get_review(ReviewRequest {
        run_id: p.run.id.clone(),
        step,
        query: String::new(),
        cursor: None,
    })
    .unwrap()
}

#[test]
fn virtual_plan_empty_save_noop_retry_and_restart_keep_exact_identity() {
    let (_dir, mut s) = fixture();
    let before = s.catalog().unwrap();
    let day = s
        .get_day_plan(DateRequest {
            date: "2026-12-07".into(),
        })
        .unwrap();
    assert_eq!(day.plan.revision, None);
    assert_eq!(day.settings.focus_target, 3);
    assert_eq!(day.settings.wip_limit, Some(3));
    assert_eq!(day.settings.stale_after_days, 7);
    assert_eq!(s.catalog().unwrap().generation, before.generation);
    let r = save(&mut s, "2026-12-07", vec![], Some(0));
    let ack = s.save_day_plan(r.clone()).unwrap();
    assert_eq!(
        s.get_day_plan(DateRequest {
            date: "2026-12-07".into()
        })
        .unwrap()
        .plan
        .revision,
        Some(1)
    );
    let noop = save(&mut s, "2026-12-07", vec![], Some(0));
    assert_eq!(
        s.save_day_plan(noop).unwrap().committed_generation,
        ack.committed_generation
    );
    capture(&mut s, "Capture from any view stays unplanned");
    let path = s.path.clone();
    drop(s);
    let mut s = Storage::new(path);
    let replay = s.save_day_plan(r.clone()).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.committed_generation, ack.committed_generation);
    let mut changed = r;
    changed.plans[0].budget_minutes = Some(1);
    assert_eq!(
        s.save_day_plan(changed).unwrap_err().code,
        "OPERATION_ID_CONFLICT"
    );
    assert!(
        s.snapshot()
            .unwrap()
            .0
            .tasks
            .iter()
            .all(|t| assignment(&s.snapshot().unwrap().0, &t.id).is_none())
    );
}

#[test]
fn capacity_sections_wip_and_filters_use_whole_snapshot_not_loaded_rows() {
    let (_dir, mut s) = fixture();
    let date = today().unwrap();
    let mut data = Dataset::default();
    for n in 1..=7 {
        data.tasks.push(task(n));
    }
    data.tasks[0].estimate_minutes = Some(90);
    data.tasks[0].status = Status::InProgress;
    data.tasks[1].estimate_minutes = Some(45);
    data.tasks[1].status = Status::InProgress;
    data.tasks[1].work_mode = WorkMode::Waiting;
    data.tasks[1].waiting_reason = Some("Blocked <script>".into());
    data.tasks[1].follow_up_on = Some(date.clone());
    data.tasks[2].estimate_minutes = Some(30);
    data.tasks[2].status = Status::Done;
    data.tasks[2].completed_at = Some(timestamp());
    data.tasks[4].status = Status::InProgress;
    data.tasks[5].status = Status::InProgress;
    data.tasks[5].work_mode = WorkMode::Waiting;
    data.tasks[5].waiting_reason = Some("Not on this plan".into());
    data.tasks[6].archived_at = Some(timestamp());
    data.day_plans.push(plan(
        &date,
        data.tasks[..4].iter().map(|t| entry(t, true)).collect(),
        Some(150),
    ));
    seed(&mut s, data);
    let snap = s.get_day_plan(DateRequest { date: date.clone() }).unwrap();
    assert_eq!(
        (
            snap.capacity.known_minutes,
            snap.capacity.completed_minutes,
            snap.capacity.unknown_count
        ),
        (165, 30, 1)
    );
    assert_eq!(snap.capacity.over_minutes, 15);
    assert_eq!(snap.capacity.unallocated_minutes, None);
    assert_eq!(snap.capacity.focus_count, 3);
    assert_eq!((snap.wip.count, snap.wip.waiting_count), (4, 2));
    assert!(snap.wip.over_limit);
    let page = s
        .planning_overview(OverviewRequest {
            date: date.clone(),
            section: Section::Ready,
            query: "no match".into(),
            filters: Filters::default(),
            cursor: None,
        })
        .unwrap();
    assert_eq!(page.total, 0);
    assert_eq!(page.snapshot.capacity.known_minutes, 165);
    assert_eq!(page.snapshot.wip.count, 4);
    let t = s.snapshot().unwrap().0.tasks[0].clone();
    let epoch = s.catalog().unwrap().epoch;
    s.set_status(StatusRequest {
        operation_id: id(),
        request_epoch: epoch,
        id: t.id,
        expected_revision: t.revision,
        status: Status::Done,
        complete_remaining_subtasks: false,
    })
    .unwrap();
    assert_eq!(
        s.get_day_plan(DateRequest { date })
            .unwrap()
            .capacity
            .known_minutes,
        165
    );
}

#[test]
fn moves_require_complete_guarded_vectors_and_commit_once_or_not_at_all() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Move me");
    let r = save(&mut s, "2026-12-06", vec![entry(&t, true)], Some(90));
    s.save_day_plan(r).unwrap();
    let before = s.snapshot().unwrap();
    let target = save(&mut s, "2026-12-07", vec![entry(&t, true)], Some(120));
    assert_eq!(
        s.save_day_plan(target.clone()).unwrap_err().code,
        "PLAN_SOURCE_REQUIRED"
    );
    assert_eq!(s.snapshot().unwrap(), before);
    let mut moved = target;
    moved.guards.push(PlanGuard {
        date: "2026-12-06".into(),
        expected_revision: Some(1),
    });
    moved.plans.push(PlanVector {
        date: "2026-12-06".into(),
        budget_minutes: Some(90),
        entries: vec![],
    });
    moved.moves.push(ReviewedMove {
        task_id: t.id.clone(),
        from_date: "2026-12-06".into(),
        to_date: "2026-12-07".into(),
    });
    let mut stale = moved.clone();
    stale.guards[1].expected_revision = Some(2);
    assert_eq!(s.save_day_plan(stale).unwrap_err().code, "PLAN_CONFLICT");
    assert_eq!(s.snapshot().unwrap(), before);
    s.ensure_open()
        .unwrap()
        .execute_batch("PRAGMA query_only=ON")
        .unwrap();
    assert!(s.save_day_plan(moved.clone()).is_err());
    assert_eq!(s.snapshot().unwrap(), before);
    let ack = s.save_day_plan(moved.clone()).unwrap();
    assert_eq!(ack.committed_generation, before.2 + 1);
    let after = s.snapshot().unwrap();
    assert_eq!(assignment(&after.0, &t.id).unwrap().date, "2026-12-07");
    assert!(
        after
            .0
            .day_plans
            .iter()
            .find(|p| p.date == "2026-12-06")
            .unwrap()
            .entries
            .is_empty()
    );
    assert_eq!(after.0.tasks[0].revision, t.revision);
    assert!(s.save_day_plan(moved).unwrap().replayed);
}

#[test]
fn waiting_and_someday_consequences_are_independent_and_atomic() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Waiting work");
    let mut e = t.editable();
    e.status = Status::InProgress;
    e.due_on = Some("2027-01-03".into());
    e.work_mode = WorkMode::Waiting;
    e.waiting_reason = Some(" \r\nAwait response 😀 \r\n".into());
    e.follow_up_on = Some("2026-12-09".into());
    e.estimate_minutes = Some(45);
    let r = edit(&mut s, &t, e);
    s.update(r).unwrap();
    let t = s.detail(t.id).unwrap().task.task;
    assert_eq!(t.waiting_reason.as_deref(), Some("Await response 😀"));
    let r = save(&mut s, "2026-12-07", vec![entry(&t, true)], None);
    s.save_day_plan(r).unwrap();
    let before = s.snapshot().unwrap();
    let c = s.catalog().unwrap();
    let mut r = WorkModeRequest {
        operation_id: id(),
        request_epoch: c.epoch,
        expected_generation: c.generation,
        id: t.id.clone(),
        expected_revision: t.revision,
        work_mode: WorkMode::Someday,
        waiting_reason: None,
        follow_up_on: None,
        confirm_stop_work: false,
        confirm_unplan: false,
        plan_guard: None,
    };
    assert_eq!(
        s.set_work_mode(r.clone()).unwrap_err().code,
        "WORK_MODE_CONFIRMATION_REQUIRED"
    );
    assert_eq!(s.snapshot().unwrap(), before);
    r.confirm_stop_work = true;
    r.confirm_unplan = true;
    r.plan_guard = Some(PlanGuard {
        date: "2026-12-07".into(),
        expected_revision: Some(1),
    });
    s.set_work_mode(r).unwrap();
    let after = s.snapshot().unwrap();
    let saved = &after.0.tasks[0];
    assert_eq!(saved.status, Status::Todo);
    assert_eq!(saved.work_mode, WorkMode::Someday);
    assert_eq!(saved.last_progress_at, t.last_progress_at);
    assert_eq!(saved.due_on, t.due_on);
    assert_eq!(saved.estimate_minutes, Some(45));
    assert!(
        saved.waiting_reason.is_none()
            && saved.follow_up_on.is_none()
            && assignment(&after.0, &saved.id).is_none()
    );
    let mut r = save(&mut s, "2026-12-08", vec![entry(saved, false)], None);
    assert_eq!(
        s.save_day_plan(r.clone()).unwrap_err().code,
        "SOMEDAY_PLAN_CONFLICT"
    );
    r.activations.push(Activation {
        task_id: saved.id.clone(),
        expected_task_revision: saved.revision,
    });
    s.save_day_plan(r).unwrap();
    let saved = s.detail(saved.id.clone()).unwrap().task;
    assert_eq!(saved.work_mode, WorkMode::Active);
    assert_eq!(saved.planned_on.as_deref(), Some("2026-12-08"));
}

#[test]
fn archived_and_trash_reservations_survive_lifecycle_until_explicitly_removed() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Reserved");
    let mut e = t.editable();
    e.estimate_minutes = Some(60);
    let r = edit(&mut s, &t, e);
    s.update(r).unwrap();
    let t = s.detail(t.id).unwrap().task.task;
    let r = save(&mut s, "2026-12-07", vec![entry(&t, false)], Some(0));
    s.save_day_plan(r).unwrap();
    for action in [
        Lifecycle::Archive,
        Lifecycle::Trash,
        Lifecycle::Restore,
        Lifecycle::Unarchive,
    ] {
        let t = s.detail(t.id.clone()).unwrap().task;
        let c = s.catalog().unwrap();
        s.lifecycle(LifecycleRequest {
            operation_id: id(),
            request_epoch: c.epoch,
            id: t.id.clone(),
            expected_revision: t.revision,
            action,
        })
        .unwrap();
        let snap = s
            .get_day_plan(DateRequest {
                date: "2026-12-07".into(),
            })
            .unwrap();
        assert_eq!(snap.capacity.known_minutes, 60);
        assert_eq!(snap.plan.entries.len(), 1);
    }
    let r = save(&mut s, "2026-12-07", vec![], Some(0));
    s.save_day_plan(r).unwrap();
    let after = s.detail(t.id).unwrap().task;
    assert_eq!(after.estimate_minutes, Some(60));
    assert_eq!(after.planned_on, None);
}

#[test]
fn new_field_bounds_and_strict_requests_reject_without_partial_writes() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Validation");
    for estimate in [0, -1, 1441, MAX_SAFE] {
        let mut e = t.editable();
        e.estimate_minutes = Some(estimate);
        let r = edit(&mut s, &t, e);
        assert_eq!(s.update(r).unwrap_err().code, "ESTIMATE_INVALID");
    }
    for reason in ["".into(), " \n\t".into(), "x\0".into(), "😀".repeat(1001)] {
        let mut e = t.editable();
        e.work_mode = WorkMode::Waiting;
        e.waiting_reason = Some(reason);
        let r = edit(&mut s, &t, e);
        assert!(s.update(r).is_err());
    }
    for budget in [-1, 1441] {
        let r = save(&mut s, "2026-12-07", vec![], Some(budget));
        assert_eq!(s.save_day_plan(r).unwrap_err().code, "CAPACITY_INVALID");
    }
    let c = s.catalog().unwrap();
    for (focus, wip, stale) in [
        (0, Some(3), 7),
        (100, Some(3), 7),
        (3, Some(0), 7),
        (3, Some(100), 7),
        (3, Some(3), 3651),
        (3, None, -1),
    ] {
        let r = SettingsRequest {
            operation_id: id(),
            request_epoch: c.epoch.clone(),
            expected_generation: c.generation,
            expected_revision: 1,
            focus_target: focus,
            wip_limit: wip,
            stale_after_days: stale,
        };
        assert_eq!(
            s.save_settings(r).unwrap_err().code,
            "PLANNING_SETTINGS_INVALID"
        );
    }
    let mut json = serde_json::to_value(edit(&mut s, &t, t.editable())).unwrap();
    json["task"]["lastProgressAt"] = timestamp().into();
    assert!(serde_json::from_value::<UpdateRequest>(json).is_err());
    let mut json = serde_json::to_value(save(&mut s, "2026-12-07", vec![], None)).unwrap();
    json["expectedGeneration"] = 0.into();
    assert!(serde_json::from_value::<SavePlanRequest>(json).is_err());
    assert_eq!(s.detail(t.id).unwrap().task.revision, 1);
    assert!(s.snapshot().unwrap().0.day_plans.is_empty());
}

#[test]
fn complete_1001_entry_plan_and_queries_page_without_omitting_hidden_reservations() {
    let (_dir, mut s) = fixture();
    let date = today().unwrap();
    let mut data = Dataset::default();
    for n in 1..=1001 {
        let mut t = task(n);
        t.estimate_minutes = Some(1);
        data.tasks.push(t);
    }
    data.day_plans.push(plan(
        &date,
        data.tasks.iter().map(|t| entry(t, false)).collect(),
        Some(1440),
    ));
    seed(&mut s, data);
    let snap = s.get_day_plan(DateRequest { date: date.clone() }).unwrap();
    assert_eq!(snap.plan.entries.len(), 1001);
    assert_eq!(snap.capacity.known_minutes, 1001);
    let mut cursor = None;
    let mut ids = HashSet::new();
    loop {
        let page = s
            .planning_overview(OverviewRequest {
                date: date.clone(),
                section: Section::Ready,
                query: String::new(),
                filters: Filters::default(),
                cursor,
            })
            .unwrap();
        assert_eq!(page.total, 1001);
        for task in page.tasks {
            assert!(ids.insert(task.id));
        }
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(ids.len(), 1001);
    let page = s
        .planning_overview(OverviewRequest {
            date: date.clone(),
            section: Section::Ready,
            query: String::new(),
            filters: Filters::default(),
            cursor: None,
        })
        .unwrap();
    let r = save(
        &mut s,
        &date,
        snap.plan.entries.into_iter().rev().collect(),
        Some(1440),
    );
    s.save_day_plan(r).unwrap();
    assert_eq!(
        s.planning_overview(OverviewRequest {
            date,
            section: Section::Ready,
            query: String::new(),
            filters: Filters::default(),
            cursor: page.next_cursor
        })
        .unwrap_err()
        .code,
        "STALE_QUERY"
    );
}

#[test]
fn stale_boundaries_review_keep_changed_marks_and_finish_counts_are_durable() {
    let (_dir, mut s) = fixture();
    let mut data = Dataset::default();
    let date = Local::now().date_naive();
    for (n, age) in [(1, 7), (2, 6)] {
        let mut t = task(n);
        let local = date
            .checked_sub_days(Days::new(age))
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap();
        t.last_progress_at = Local
            .from_local_datetime(&local)
            .earliest()
            .unwrap()
            .with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        data.tasks.push(t);
    }
    seed(&mut s, data);
    let p = start(&mut s, ReviewKind::Weekly);
    assert_eq!(p.counts.total, 2);
    assert_eq!(p.steps[1].total, 1);
    assert_eq!(p.remaining_entities, 2);
    let t = p.candidates[0].task.as_ref().unwrap().clone();
    let req = action(&p, &p.candidates[0], ReviewAction::Keep);
    s.review_action(req.clone()).unwrap();
    let after = read_review(&mut s, &p, 0);
    assert_eq!(after.counts.reviewed, 1);
    assert_eq!(
        s.detail(t.id.clone()).unwrap().task.last_progress_at,
        t.last_progress_at
    );
    let saved = s.detail(t.id.clone()).unwrap().task.task;
    let mut e = saved.editable();
    e.title.push_str(" renamed");
    let r = edit(&mut s, &saved, e);
    s.update(r).unwrap();
    let after = read_review(&mut s, &p, 0);
    assert!(
        after
            .candidates
            .iter()
            .find(|c| c.entity_id == t.id)
            .unwrap()
            .changed_since_reviewed
    );
    assert!(s.review_action(req).unwrap().replayed);
    let path = s.path.clone();
    drop(s);
    let mut s = Storage::new(path);
    let after = read_review(&mut s, &p, 0);
    assert_eq!(after.run.id, p.run.id);
    assert_eq!(after.counts.remaining, 2);
    let r = FinishRequest {
        operation_id: id(),
        request_epoch: after.epoch.clone(),
        expected_generation: after.generation,
        run_id: after.run.id.clone(),
        expected_revision: after.run.revision,
        confirm_remaining: false,
    };
    assert_eq!(
        s.finish_review(r.clone()).unwrap_err().code,
        "REVIEW_REMAINING_CONFIRMATION_REQUIRED"
    );
    let mut r = r;
    r.confirm_remaining = true;
    s.finish_review(r).unwrap();
    let next = start(&mut s, ReviewKind::Weekly);
    assert_eq!(next.counts.reviewed, 0);
    assert_eq!(next.steps[1].total, 1);
}

#[test]
fn progress_age_clamps_extreme_portable_timestamps_without_panicking() {
    let (date, age, clock) = progress_age("0001-01-01T00:00:00.000Z", "2026-12-07").unwrap();
    assert_eq!(date, "0001-01-01");
    assert!(age > 700_000 && !clock);
    let (date, age, clock) = progress_age("9999-12-31T23:59:59.999Z", "2026-12-07").unwrap();
    assert_eq!(date, "9999-12-31");
    assert_eq!(age, 0);
    assert!(clock);
    let (date, age, clock) = progress_age("0001-01-01T00:00:00.000Z", "0001-01-01").unwrap();
    assert_eq!((date.as_str(), age, clock), ("0001-01-01", 0, false));
}

#[test]
fn plan_saves_write_only_changed_entry_rows() {
    let (_dir, mut s) = fixture();
    let (a, b, c) = (
        capture(&mut s, "A"),
        capture(&mut s, "B"),
        capture(&mut s, "C"),
    );
    let date = "2026-12-08";
    let rows = |s: &mut Storage| -> Vec<(String, i64, i64, i64)> {
        let conn = s.backdoor();
        let mut statement = conn
            .prepare("SELECT task_id,rowid,position,focus FROM plan_entries WHERE plan_on=?1 ORDER BY position")
            .unwrap();
        statement
            .query_map([date], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let request = save(
        &mut s,
        date,
        vec![entry(&a, false), entry(&b, true)],
        Some(60),
    );
    s.save_day_plan(request).unwrap();
    let created = rows(&mut s);
    assert_eq!(created.len(), 2);

    let request = save(
        &mut s,
        date,
        vec![entry(&a, false), entry(&b, true)],
        Some(90),
    );
    s.save_day_plan(request).unwrap();
    let plan = s
        .get_day_plan(DateRequest { date: date.into() })
        .unwrap()
        .plan;
    assert_eq!((plan.budget_minutes, plan.revision), (Some(90), Some(2)));
    assert_eq!(
        rows(&mut s),
        created,
        "a budget-only save must not rewrite the unchanged entries"
    );

    let request = save(
        &mut s,
        date,
        vec![entry(&b, true), entry(&a, false)],
        Some(90),
    );
    s.save_day_plan(request).unwrap();
    let swapped = rows(&mut s);
    assert_eq!(
        swapped
            .iter()
            .map(|r| (r.0.as_str(), r.2, r.3))
            .collect::<Vec<_>>(),
        vec![(b.id.as_str(), 0, 1), (a.id.as_str(), 1, 0)]
    );
    assert!(
        swapped
            .iter()
            .all(|r| created.iter().any(|o| o.0 == r.0 && o.1 == r.1)),
        "a reorder moves the existing rows instead of recreating them"
    );

    let request = save(
        &mut s,
        date,
        vec![entry(&b, true), entry(&c, false), entry(&a, true)],
        Some(90),
    );
    s.save_day_plan(request).unwrap();
    let inserted = rows(&mut s);
    assert_eq!(inserted.len(), 3);
    assert_eq!(
        inserted[0].1, swapped[0].1,
        "an untouched leading row is left alone"
    );

    let request = save(&mut s, date, vec![entry(&b, true)], Some(90));
    s.save_day_plan(request).unwrap();
    assert_eq!(rows(&mut s).len(), 1);
    let plan = s
        .get_day_plan(DateRequest { date: date.into() })
        .unwrap()
        .plan;
    assert_eq!(
        plan.entries
            .iter()
            .map(|e| e.task_id.as_str())
            .collect::<Vec<_>>(),
        vec![b.id.as_str()]
    );
}

#[test]
fn plans_created_out_of_date_order_stay_date_ordered_in_the_retained_dataset() {
    // storage::verify_cache compares the retained dataset with a fresh read after every commit, and a fresh read
    // returns plans ordered by date, so every creation order has to land in that order.
    let dates = ["2026-12-08", "2026-12-09", "2026-12-10"];
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let (_dir, mut s) = fixture();
        for index in order {
            let task = capture(&mut s, &format!("Task {index}"));
            let request = save(&mut s, dates[index], vec![entry(&task, false)], Some(60));
            s.save_day_plan(request).unwrap();
        }
        let stored: Vec<String> = s
            .backdoor()
            .prepare("SELECT date FROM day_plans ORDER BY date")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(stored, dates, "creation order {order:?}");
    }
}

#[test]
fn randomized_plan_edits_keep_stored_rows_identical_to_the_dataset() {
    use std::collections::BTreeMap;
    // Every commit already proves the cached dataset equals a fresh database read (storage::verify_cache), so this
    // only has to drive many valid edits and compare the service's view with an independent model.
    let (_dir, mut s) = fixture();
    let tasks: Vec<TaskDetail> = (0..14)
        .map(|n| capture(&mut s, &format!("Task {n}")))
        .collect();
    let dates = ["2026-12-08", "2026-12-09", "2026-12-10"];
    let mut model: BTreeMap<String, Vec<PlanEntry>> =
        dates.iter().map(|d| (d.to_string(), vec![])).collect();
    let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = move |bound: usize| -> usize {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % bound as u64) as usize
    };
    let mut kinds = [0usize; 6];
    for step in 0..400usize {
        let planned: HashSet<String> = model
            .values()
            .flatten()
            .map(|e| e.task_id.clone())
            .collect();
        let free: Vec<&TaskDetail> = tasks.iter().filter(|t| !planned.contains(&t.id)).collect();
        let date = dates[next(3)];
        let mut entries = model[date].clone();
        let budget = Some((step % 600) as i64);
        let kind = next(6);
        match kind {
            0 if entries.len() >= 2 => {
                let (i, j) = (next(entries.len()), next(entries.len()));
                entries.swap(i, j);
            }
            1 if !free.is_empty() => {
                let task = free[next(free.len())];
                let at = next(entries.len() + 1);
                entries.insert(at, entry(task, next(2) == 0));
            }
            2 if !entries.is_empty() => {
                entries.remove(next(entries.len()));
            }
            3 if !entries.is_empty() => {
                let i = next(entries.len());
                entries[i].focus = !entries[i].focus;
            }
            4 => {}
            5 => {
                let sources: Vec<&str> = dates
                    .iter()
                    .copied()
                    .filter(|d| !model[*d].is_empty())
                    .collect();
                if sources.is_empty() {
                    continue;
                }
                let from = sources[next(sources.len())];
                let others: Vec<&str> = dates.iter().copied().filter(|d| *d != from).collect();
                let to = others[next(others.len())];
                let mut source_entries = model[from].clone();
                let moved = source_entries.remove(next(source_entries.len()));
                let mut target_entries = model[to].clone();
                target_entries.insert(next(target_entries.len() + 1), moved.clone());
                let from_snapshot = s.get_day_plan(DateRequest { date: from.into() }).unwrap();
                let to_snapshot = s.get_day_plan(DateRequest { date: to.into() }).unwrap();
                s.save_day_plan(SavePlanRequest {
                    operation_id: id(),
                    request_epoch: to_snapshot.epoch.clone(),
                    expected_generation: to_snapshot.generation,
                    guards: vec![
                        PlanGuard {
                            date: to.into(),
                            expected_revision: to_snapshot.plan.revision,
                        },
                        PlanGuard {
                            date: from.into(),
                            expected_revision: from_snapshot.plan.revision,
                        },
                    ],
                    plans: vec![
                        PlanVector {
                            date: to.into(),
                            entries: target_entries.clone(),
                            budget_minutes: to_snapshot.plan.budget_minutes,
                        },
                        PlanVector {
                            date: from.into(),
                            entries: source_entries.clone(),
                            budget_minutes: from_snapshot.plan.budget_minutes,
                        },
                    ],
                    moves: vec![ReviewedMove {
                        task_id: moved.task_id.clone(),
                        from_date: from.into(),
                        to_date: to.into(),
                    }],
                    activations: vec![],
                })
                .unwrap();
                model.insert(to.into(), target_entries);
                model.insert(from.into(), source_entries);
                kinds[kind] += 1;
                continue;
            }
            _ => continue,
        }
        let request = save(&mut s, date, entries.clone(), budget);
        s.save_day_plan(request).unwrap();
        model.insert(date.into(), entries);
        kinds[kind] += 1;
        for d in dates {
            assert_eq!(
                s.get_day_plan(DateRequest { date: d.into() })
                    .unwrap()
                    .plan
                    .entries,
                model[d],
                "step {step}, date {d}"
            );
        }
    }
    assert!(
        kinds.iter().all(|n| *n > 10),
        "every edit kind must be exercised: {kinds:?}"
    );
}

#[test]
#[ignore = "bounded optimized M3 profiling; run explicitly with --release --ignored"]
fn profile_m3_hot_paths_at_10k() {
    use std::{collections::BTreeMap, hint::black_box, sync::atomic::Ordering, time::Instant};
    // The per-commit cache equality proof would be timed here; the functional tests keep it on.
    crate::storage::VERIFY_CACHE.store(false, Ordering::Relaxed);
    let (_dir, mut s) = fixture();
    let today_date = Local::now().date_naive();
    let stale = Local::now()
        .checked_sub_days(Days::new(30))
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    let mut data = Dataset::default();
    for n in 1..=10_000usize {
        let mut t = task(n);
        t.last_progress_at = stale.clone();
        t.estimate_minutes = (n % 5 != 0).then_some(15 + (n % 4) as i64 * 15);
        if n % 3 == 0 {
            t.status = Status::Done;
            t.completed_at = Some(timestamp());
        }
        data.tasks.push(t);
    }
    let open: Vec<usize> = (1..=10_000usize).filter(|n| n % 3 != 0).collect();
    let dates: Vec<String> = (0..100u64)
        .map(|i| {
            today_date
                .checked_sub_days(Days::new(30))
                .unwrap()
                .checked_add_days(Days::new(i))
                .unwrap()
                .format("%Y-%m-%d")
                .to_string()
        })
        .collect();
    for (i, date) in dates.iter().enumerate() {
        let entries = open[i * 10..i * 10 + 10]
            .iter()
            .map(|n| PlanEntry {
                task_id: data.tasks[n - 1].id.clone(),
                focus: n % 10 == 1,
            })
            .collect();
        data.day_plans.push(plan(date, entries, Some(480)));
    }
    let moving = data.tasks[open[0] - 1].id.clone();
    seed(&mut s, data);
    let mut metrics: BTreeMap<&str, Vec<f64>> = Default::default();
    let (a, b) = (dates[0].clone(), dates[1].clone());
    let run = start(&mut s, ReviewKind::Weekly);
    let step = (0..6)
        .find(|n| !read_review(&mut s, &run, *n).candidates.is_empty())
        .unwrap_or(0);
    for sample in 0..25 {
        let mut measure = |name: &'static str, started: Instant| {
            if sample >= 5 {
                metrics
                    .entry(name)
                    .or_default()
                    .push(started.elapsed().as_secs_f64() * 1000.0);
            }
        };
        let started = Instant::now();
        black_box(s.get_day_plan(DateRequest { date: a.clone() }).unwrap());
        measure("getDayPlan", started);
        let started = Instant::now();
        black_box(
            s.planning_overview(OverviewRequest {
                date: a.clone(),
                section: Section::Ready,
                query: String::new(),
                filters: Filters::default(),
                cursor: None,
            })
            .unwrap(),
        );
        measure("planningOverviewReady", started);
        let (first, second) = (
            s.get_day_plan(DateRequest { date: a.clone() }).unwrap(),
            s.get_day_plan(DateRequest { date: b.clone() }).unwrap(),
        );
        let (from, to) = if first.plan.entries.iter().any(|e| e.task_id == moving) {
            (first, second)
        } else {
            (second, first)
        };
        let mut target = to.plan.entries.clone();
        target.push(PlanEntry {
            task_id: moving.clone(),
            focus: false,
        });
        let change = PlanChange {
            guards: vec![
                PlanGuard {
                    date: to.plan.date.clone(),
                    expected_revision: to.plan.revision,
                },
                PlanGuard {
                    date: from.plan.date.clone(),
                    expected_revision: from.plan.revision,
                },
            ],
            plans: vec![
                PlanVector {
                    date: to.plan.date.clone(),
                    budget_minutes: to.plan.budget_minutes,
                    entries: target,
                },
                PlanVector {
                    date: from.plan.date.clone(),
                    budget_minutes: from.plan.budget_minutes,
                    entries: from
                        .plan
                        .entries
                        .iter()
                        .filter(|e| e.task_id != moving)
                        .cloned()
                        .collect(),
                },
            ],
            moves: vec![ReviewedMove {
                task_id: moving.clone(),
                from_date: from.plan.date.clone(),
                to_date: to.plan.date.clone(),
            }],
            activations: vec![],
        };
        let started = Instant::now();
        black_box(
            s.preview_day_plan(PreviewPlanRequest {
                date: to.plan.date.clone(),
                request_epoch: to.epoch.clone(),
                expected_generation: to.generation,
                change: change.clone(),
            })
            .unwrap(),
        );
        measure("previewDayPlanMove", started);
        let started = Instant::now();
        black_box(
            s.save_day_plan(SavePlanRequest {
                operation_id: id(),
                request_epoch: to.epoch.clone(),
                expected_generation: to.generation,
                guards: change.guards,
                plans: change.plans,
                moves: change.moves,
                activations: change.activations,
            })
            .unwrap(),
        );
        measure("saveDayPlanMove", started);
        let started = Instant::now();
        let page = read_review(&mut s, &run, step);
        measure("getReviewStep", started);
        let started = Instant::now();
        black_box(
            s.review_action(action(&page, &page.candidates[0], ReviewAction::Keep))
                .unwrap(),
        );
        measure("reviewActionKeep", started);
    }
    let result: serde_json::Map<String, serde_json::Value> = metrics
        .into_iter()
        .map(|(name, mut samples)| {
            samples.sort_by(f64::total_cmp);
            (
                name.into(),
                serde_json::json!({
                    "medianMs": samples[10], "p95Ms": samples[18], "samples": samples.len()
                }),
            )
        })
        .collect();
    println!(
        "M3_PROFILE step={step} {}",
        serde_json::Value::Object(result)
    );
    crate::storage::VERIFY_CACHE.store(true, Ordering::Relaxed);
}

#[test]
fn dataset_cache_follows_commits_and_falls_back_for_foreign_writes_failures_and_imports() {
    let (_dir, mut s) = fixture();
    s.dataset_reads = 0;
    let t = capture(&mut s, "Cached capture");
    assert_eq!(
        s.dataset_reads, 0,
        "a commit installs its own validated result, so no read decodes the database again"
    );
    let cached = s.snapshot().unwrap().0;
    assert_eq!(s.dataset_reads, 0);
    assert!(
        cached == database::read_dataset(s.backdoor()).unwrap(),
        "the cache equals a fresh canonical read"
    );

    // Another connection's commit changes SQLite's data_version although the generation did not change.
    let foreign = Connection::open(&s.path).unwrap();
    foreign
        .execute(
            "UPDATE tasks SET title='Foreign title' WHERE id=?1",
            [&t.id],
        )
        .unwrap();
    let reads = s.dataset_reads;
    assert_eq!(
        s.detail(t.id.clone()).unwrap().task.task.title,
        "Foreign title"
    );
    assert_eq!(s.dataset_reads, reads + 1);
    s.detail(t.id.clone()).unwrap();
    assert_eq!(
        s.dataset_reads,
        reads + 1,
        "unchanged data is served from the cache"
    );

    // A replayed receipt changes nothing, so it keeps the cache.
    let request = CreateRequest {
        operation_id: id(),
        request_epoch: s.catalog().unwrap().epoch,
        title: "Replayed".into(),
    };
    s.create_v2(request.clone()).unwrap();
    let reads = s.dataset_reads;
    assert!(s.create_v2(request).unwrap().replayed);
    assert!(s.cache.is_some());
    assert_eq!(s.dataset_reads, reads);

    // Any failed write drops the connection and the cache.
    let wrong_epoch = CreateRequest {
        operation_id: id(),
        request_epoch: id(),
        title: "Wrong epoch".into(),
    };
    assert_eq!(s.create_v2(wrong_epoch).unwrap_err().code, "STALE_DATASET");
    assert!(s.cache.is_none());
    let reads = s.dataset_reads;
    let after_failure = s.snapshot().unwrap().0;
    assert_eq!(s.dataset_reads, reads + 1);
    assert!(after_failure == database::read_dataset(s.backdoor()).unwrap());

    // A committed restore discards the cache instead of predicting the merged graph.
    let mut incoming = s.snapshot().unwrap().0;
    incoming.tasks[0].notes = "Restored notes".into();
    let (_, p) = preview(
        &mut s,
        incoming,
        Mode::Merge,
        Resolutions {
            tasks: vec![TaskResolution {
                id: t.id.clone(),
                choice: Choice::UseBackup,
            }],
            ..Default::default()
        },
    );
    assert!(p.can_apply);
    s.apply(apply(&p)).unwrap();
    assert!(s.cache.is_none());
    assert_eq!(s.detail(t.id).unwrap().task.task.notes, "Restored notes");
}

#[test]
fn review_action_and_checkpoint_roll_back_together_and_strict_defer_decodes() {
    let (_dir, mut s) = fixture();
    capture(&mut s, "Review me");
    let p = start(&mut s, ReviewKind::Weekly);
    let before = s.snapshot().unwrap();
    let r = action(
        &p,
        &p.candidates[0],
        ReviewAction::Complete {
            complete_remaining_subtasks: false,
        },
    );
    s.ensure_open()
        .unwrap()
        .execute_batch("PRAGMA query_only=ON")
        .unwrap();
    assert!(s.review_action(r.clone()).is_err());
    assert_eq!(s.snapshot().unwrap(), before);
    s.review_action(r).unwrap();
    let after = s.snapshot().unwrap();
    assert_eq!(after.0.tasks[0].status, Status::Done);
    assert!(after.0.tasks[0].last_reviewed_at.is_some());
    assert_eq!(after.0.tasks[0].revision, 2);
    assert_eq!(after.0.reviews.marks.len(), 1);
    let value = serde_json::json!({"kind":"defer","choice":"someday","confirmStopWork":true,"confirmUnplan":false,"planGuard":null});
    let parsed: ReviewAction = serde_json::from_value(value.clone()).unwrap();
    assert!(matches!(parsed, ReviewAction::Defer { .. }));
    let mut bad = value;
    bad["extra"] = true.into();
    assert!(serde_json::from_value::<ReviewAction>(bad).is_err());
}

#[test]
fn missing_project_actions_cover_empty_completed_waiting_someday_and_archived() {
    let (_dir, mut s) = fixture();
    let mut data = Dataset::default();
    for n in 1..=6 {
        let project = Entity {
            id: id(),
            name: format!("Project {n}"),
            created_at: timestamp(),
            updated_at: timestamp(),
            revision: 1,
        };
        if n > 1 {
            let mut t = task(n);
            t.project_id = Some(project.id.clone());
            match n {
                2 => {
                    t.status = Status::Done;
                    t.completed_at = Some(timestamp());
                }
                3 => {
                    t.work_mode = WorkMode::Waiting;
                    t.waiting_reason = Some("Await response".into());
                }
                4 => t.work_mode = WorkMode::Someday,
                5 => t.archived_at = Some(timestamp()),
                _ => {}
            }
            data.tasks.push(t);
        }
        data.projects.push(project);
    }
    seed(&mut s, data);
    let p = start(&mut s, ReviewKind::Weekly);
    let projects = read_review(&mut s, &p, 3);
    assert_eq!(projects.counts.total, 5);
    s.advance_review(AdvanceRequest {
        operation_id: id(),
        request_epoch: p.epoch,
        expected_generation: p.generation,
        run_id: p.run.id.clone(),
        expected_revision: p.run.revision,
        step: 3,
    })
    .unwrap();
    let projects = read_review(&mut s, &projects, 3);
    let c = projects.candidates[0].clone();
    s.review_action(action(&projects, &c, ReviewAction::ReviewProject))
        .unwrap();
    let meta = s.catalog().unwrap();
    s.remove_entity(
        RemoveEntityRequest {
            operation_id: id(),
            request_epoch: meta.epoch,
            id: c.entity_id,
            expected_revision: c.revision,
            expected_generation: meta.generation,
        },
        false,
    )
    .unwrap();
    assert_eq!(read_review(&mut s, &projects, 3).no_longer_available, 1);
}

#[test]
fn portable_v2_roundtrip_and_v1_merge_presence_preserve_m3_content() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Portable waiting");
    let mut e = t.editable();
    e.work_mode = WorkMode::Waiting;
    e.waiting_reason = Some("Waiting literally <b>".into());
    e.follow_up_on = Some("2026-12-09".into());
    e.estimate_minutes = Some(45);
    let r = edit(&mut s, &t, e);
    s.update(r).unwrap();
    let t = s.detail(t.id).unwrap().task.task;
    let r = save(&mut s, "2026-12-07", vec![entry(&t, true)], Some(150));
    s.save_day_plan(r).unwrap();
    start(&mut s, ReviewKind::Weekly);
    let before = s.snapshot().unwrap().0;
    let (_, bytes) = serialize(before.clone()).unwrap();
    let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(v["formatVersion"], 2);
    assert!(v["data"].get("reviews").is_none());
    assert!(v["data"]["tasks"][0].get("plannedOn").is_none());
    let parsed = parse(&bytes).unwrap();
    assert_eq!(parsed.data.day_plans, before.day_plans);
    assert!(parsed.data.reviews.runs.is_empty());
    let mut old = before.clone();
    old.tasks[0].title = "Older file chosen title".into();
    let token = match s
        .select_bytes(Storage::serialize_legacy(old, 2).unwrap(), "Legacy".into())
        .unwrap()
    {
        SelectionResult::Selected {
            token,
            format_version,
            ..
        } => {
            assert_eq!(format_version, 1);
            token
        }
        _ => panic!(),
    };
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: Resolutions {
                tasks: vec![TaskResolution {
                    id: t.id.clone(),
                    choice: Choice::UseBackup,
                }],
                ..Default::default()
            },
        })
        .unwrap();
    assert!(p.can_apply);
    assert!(p.compatibility.as_ref().unwrap().contains("preserves"));
    s.apply(apply(&p)).unwrap();
    let after = s.snapshot().unwrap().0;
    assert_eq!(after.tasks[0].work_mode, WorkMode::Waiting);
    assert_eq!(after.tasks[0].estimate_minutes, Some(45));
    assert_eq!(after.tasks[0].last_progress_at, t.last_progress_at);
    assert_eq!(after.day_plans, before.day_plans);
    assert_eq!(after.planning_settings, before.planning_settings);
    let token = match s
        .select_bytes(
            Storage::serialize_legacy(after, 2).unwrap(),
            "Legacy replace".into(),
        )
        .unwrap()
    {
        SelectionResult::Selected { token, .. } => token,
        _ => panic!(),
    };
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Default::default(),
        })
        .unwrap();
    assert!(
        p.compatibility
            .as_ref()
            .unwrap()
            .contains("clears all plans")
    );
    s.apply(apply(&p)).unwrap();
    let replaced = s.snapshot().unwrap().0;
    assert!(replaced.day_plans.is_empty() && replaced.reviews.runs.is_empty());
    assert_eq!(replaced.tasks[0].work_mode, WorkMode::Active);
    assert_eq!(
        (
            replaced.planning_settings.focus_target,
            replaced.planning_settings.wip_limit,
            replaced.planning_settings.stale_after_days
        ),
        (3, Some(3), 7)
    );
    let (_, p) = preview(
        &mut s,
        parsed.data.clone(),
        Mode::Replace,
        Default::default(),
    );
    let old_epoch = s.catalog().unwrap().epoch;
    s.apply(apply(&p)).unwrap();
    let after = s.snapshot().unwrap();
    assert_ne!(after.1, old_epoch);
    assert!(after.0.reviews.runs.is_empty());
    assert_eq!(after.0.tasks, parsed.data.tasks);
}

#[test]
fn merge_resolves_date_plans_cross_date_assignments_settings_and_someday_explicitly() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Shared intention");
    let r = save(&mut s, "2026-12-07", vec![entry(&t, true)], Some(90));
    s.save_day_plan(r).unwrap();
    let mut incoming = s.snapshot().unwrap().0;
    incoming.day_plans = vec![plan("2026-12-08", vec![entry(&t, false)], None)];
    incoming.planning_settings.focus_target = 4;
    let (token, p) = preview(&mut s, incoming, Mode::Merge, Default::default());
    assert!(p.conflicts.iter().any(|c| c.kind == "settings"));
    let choices = Resolutions {
        settings: Some(Choice::UseBackup),
        ..Default::default()
    };
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: choices.clone(),
        })
        .unwrap();
    assert!(p.conflicts.iter().any(|c| c.kind == "assignment"));
    assert!(!p.can_apply);
    let mut choices = choices;
    choices.assignments.push(AssignmentResolution {
        task_id: t.id.clone(),
        date: Some("2026-12-08".into()),
        activate: false,
    });
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: choices,
        })
        .unwrap();
    assert!(p.can_apply);
    assert_eq!(p.planning.assignments.moved, 1);
    assert_eq!(p.planning.assignments.focus_changed, 1);
    s.apply(apply(&p)).unwrap();
    let local = s.snapshot().unwrap().0;
    assert_eq!(local.planning_settings.focus_target, 4);
    assert_eq!(assignment(&local, &t.id).unwrap().date, "2026-12-08");
    let mut incoming = local.clone();
    incoming.day_plans.clear();
    incoming.tasks[0].work_mode = WorkMode::Someday;
    let (token, _) = preview(&mut s, incoming, Mode::Merge, Default::default());
    let choices = Resolutions {
        tasks: vec![TaskResolution {
            id: t.id.clone(),
            choice: Choice::UseBackup,
        }],
        ..Default::default()
    };
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: choices.clone(),
        })
        .unwrap();
    assert!(p.conflicts.iter().any(|c| c.kind == "assignment"));
    let mut choices = choices;
    choices.assignments.push(AssignmentResolution {
        task_id: t.id.clone(),
        date: None,
        activate: false,
    });
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: choices,
        })
        .unwrap();
    assert!(p.can_apply);
    s.apply(apply(&p)).unwrap();
    let after = s.snapshot().unwrap().0;
    assert_eq!(after.tasks[0].work_mode, WorkMode::Someday);
    assert!(assignment(&after, &t.id).is_none());
}

#[test]
fn plan_conflicts_carry_titles_for_tasks_known_locally_or_only_in_the_backup() {
    let (_dir, mut s) = fixture();
    let (a, b) = (task(1), task(2));
    let mut local = Dataset::default();
    local
        .day_plans
        .push(plan("2026-12-07", vec![entry(&a, true)], Some(60)));
    local.tasks.extend([a.clone(), b]);
    seed(&mut s, local);
    let mut incoming = s.snapshot().unwrap().0;
    incoming
        .tasks
        .iter_mut()
        .find(|t| t.id == a.id)
        .unwrap()
        .title = "Renamed in the backup".into();
    let mut only_backup = task(3);
    only_backup.title = "Only in the backup".into();
    incoming.tasks.push(only_backup.clone());
    incoming.day_plans = vec![plan(
        "2026-12-07",
        vec![entry(&only_backup, false), entry(&a, false)],
        None,
    )];
    let keep_local_task = Resolutions {
        tasks: vec![TaskResolution {
            id: a.id.clone(),
            choice: Choice::KeepLocal,
        }],
        ..Default::default()
    };
    let (_, p) = preview(&mut s, incoming, Mode::Merge, keep_local_task);
    let conflict = p.conflicts.iter().find(|c| c.kind == "plan").unwrap();
    let Some(PlanningConflict::Plan { titles, .. }) = &conflict.planning else {
        panic!("a differing same-date plan must be a plan conflict");
    };
    assert_eq!(titles.len(), 2);
    assert_eq!(titles.get(&a.id).map(String::as_str), Some("Task 1"));
    assert_eq!(
        titles.get(&only_backup.id).map(String::as_str),
        Some("Only in the backup")
    );
}

#[test]
fn invalid_portable_graph_keys_assignments_and_modes_fail_the_entire_file() {
    let mut data = Dataset::default();
    data.tasks.push(task(1));
    data.day_plans
        .push(plan("2026-12-07", vec![entry(&data.tasks[0], false)], None));
    let (_, bytes) = serialize(data).unwrap();
    let valid: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    for case in 0..7 {
        let mut v = valid.clone();
        match case {
            0 => v["data"]["dayPlans"]
                .as_array_mut()
                .unwrap()
                .push(valid["data"]["dayPlans"][0].clone()),
            1 => {
                let mut p = valid["data"]["dayPlans"][0].clone();
                p["date"] = "2026-12-08".into();
                v["data"]["dayPlans"].as_array_mut().unwrap().push(p);
            }
            2 => v["data"]["tasks"][0]["workMode"] = "someday".into(),
            3 => v["data"]["tasks"][0]["estimateMinutes"] = 0.into(),
            4 => v["data"]["planningSettings"]["focusTarget"] = 100.into(),
            5 => {
                v["data"]["tasks"][0]["plannedOn"] = "2026-12-07".into();
            }
            _ => {
                v["data"]["planningSettings"]
                    .as_object_mut()
                    .unwrap()
                    .remove("wipLimit");
            }
        }
        assert!(
            parse(&serde_json::to_vec(&v).unwrap()).is_err(),
            "case {case}"
        );
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OldEdit {
    title: String,
    notes: String,
    status: Status,
    importance: Importance,
    due_on: Option<String>,
    project_id: Option<String>,
    tag_ids: Vec<String>,
    subtasks: Vec<ChecklistItem>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OldUpdate {
    operation_id: String,
    request_epoch: String,
    id: String,
    expected_revision: i64,
    expected_catalog_generation: i64,
    task: OldEdit,
    complete_remaining_subtasks: bool,
    reopen_for_checklist: bool,
}
fn v2_fixture(
    path: &std::path::Path,
) -> (String, String, serde_json::Value, Vec<(Vec<u8>, String)>) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let conn = Connection::open(path).unwrap();
    for (_, sql) in database::TABLES {
        conn.execute_batch(sql).unwrap();
    }
    let epoch = id();
    let task = id();
    let now = timestamp();
    conn.execute("INSERT INTO dataset_meta VALUES(1,?1,7)", [&epoch])
        .unwrap();
    conn.execute("INSERT INTO tasks(sequence,id,title,notes,status,importance,created_at,updated_at,revision) VALUES(1,?1,'Edited title','Preserved notes','todo','high',?2,?2,2)",params![task,now]).unwrap();
    conn.execute("UPDATE sqlite_sequence SET seq=25 WHERE name='tasks'", [])
        .unwrap();
    let req = CreateRequest {
        operation_id: task.clone(),
        request_epoch: epoch.clone(),
        title: "Original capture title".into(),
    };
    let ack = MutationAck {
        operation_id: task.clone(),
        request_epoch: epoch.clone(),
        result_epoch: epoch.clone(),
        committed_generation: 2,
        replayed: false,
        effect: Effect::Task {
            task_id: task.clone(),
            revision: 1,
            changed: true,
        },
        recovery_copy_id: None,
    };
    database::insert_receipt(
        &conn,
        "create_task",
        &epoch,
        &task,
        &database::fingerprint("create_task", &req).unwrap(),
        &ack,
    )
    .unwrap();
    let update = OldUpdate {
        operation_id: id(),
        request_epoch: epoch.clone(),
        id: task.clone(),
        expected_revision: 1,
        expected_catalog_generation: 2,
        task: OldEdit {
            title: "Edited title".into(),
            notes: "Preserved notes".into(),
            status: Status::Todo,
            importance: Importance::High,
            due_on: None,
            project_id: None,
            tag_ids: vec![],
            subtasks: vec![],
        },
        complete_remaining_subtasks: false,
        reopen_for_checklist: false,
    };
    let mut ack = ack;
    ack.operation_id = update.operation_id.clone();
    ack.committed_generation = 3;
    ack.effect = Effect::Task {
        task_id: task.clone(),
        revision: 2,
        changed: true,
    };
    database::insert_receipt(
        &conn,
        "update_task",
        &epoch,
        &update.operation_id,
        &database::fingerprint("update_task", &update).unwrap(),
        &ack,
    )
    .unwrap();
    conn.execute_batch("PRAGMA user_version=2").unwrap();
    let mut statement = conn
        .prepare("SELECT request_hash,result_json FROM operation_receipts ORDER BY operation_id")
        .unwrap();
    let receipts = statement
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    (epoch, task, serde_json::to_value(update).unwrap(), receipts)
}
#[test]
fn v2_migration_preserves_high_water_epoch_and_byte_exact_legacy_receipts() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let path = dir.path().join("data").join("cue.sqlite3");
    let (epoch, task, legacy, receipts) = v2_fixture(&path);
    let mut s = Storage::new(path.clone());
    let c = s.catalog().unwrap();
    assert_eq!((c.epoch, c.generation), (epoch.clone(), 7));
    let t = s.detail(task.clone()).unwrap().task;
    assert_eq!(t.title, "Edited title");
    assert_eq!(t.revision, 2);
    assert_eq!(t.last_progress_at, t.created_at);
    let conn = s.ensure_open().unwrap();
    assert_eq!(database::capture_high_water(conn).unwrap(), 25);
    let mut statement = conn
        .prepare("SELECT request_hash,result_json FROM operation_receipts ORDER BY operation_id")
        .unwrap();
    let after = statement
        .query_map([], |r| {
            Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, String>(1)?))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    drop(statement);
    assert_eq!(after, receipts);
    assert!(s.update_wire(legacy.clone()).unwrap().replayed);
    let mut absent = legacy;
    absent["operationId"] = id().into();
    assert_eq!(
        s.update_wire(absent).unwrap_err().code,
        "REQUEST_VERSION_UNSUPPORTED"
    );
    let copies = s.recoveries().unwrap().copies;
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0].schema_version, 2);
    assert_eq!(copies[0].format_version, None);
    let recovery =
        Connection::open_with_flags(&copies[0].path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
    database::verify_schema(&recovery, 2).unwrap();
    let next = capture(&mut s, "After migration");
    assert_eq!(next.capture_order, 26);
    drop(s);
    let mut reopened = Storage::new(path);
    assert_eq!(reopened.recoveries().unwrap().copies.len(), 1);
    assert_eq!(
        reopened.detail(task).unwrap().task.work_mode,
        WorkMode::Active
    );
}

pub(crate) fn crash_at(phase: &str) {
    if std::env::var("CUE_M3_CRASH_PHASE").is_ok_and(|p| p == phase) {
        std::process::exit(0);
    }
}
#[test]
fn m3_crash_worker() {
    let Ok(path) = std::env::var("CUE_M3_CRASH_DB") else {
        return;
    };
    let mut s = Storage::new(path.into());
    if let Ok(request) = std::env::var("CUE_M3_CRASH_REQUEST") {
        s.save_day_plan(serde_json::from_str(&request).unwrap())
            .unwrap();
    } else {
        s.catalog().unwrap();
    }
}
#[test]
fn plan_and_migration_crashes_leave_original_or_complete_committed_graphs() {
    for phase in [
        "after_domain",
        "before_receipt_commit",
        "after_mutation_commit",
    ] {
        let (_dir, mut s) = fixture();
        let t = capture(&mut s, "Crash reservation");
        let r = save(&mut s, "2026-12-07", vec![entry(&t, true)], Some(90));
        let path = s.path.clone();
        let before = s.snapshot().unwrap();
        drop(s);
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "m3_tests::m3_crash_worker"])
            .env("CUE_M3_CRASH_DB", &path)
            .env("CUE_M3_CRASH_PHASE", phase)
            .env("CUE_M3_CRASH_REQUEST", serde_json::to_string(&r).unwrap())
            .output()
            .unwrap();
        assert!(result.status.success(), "{phase}");
        let mut s = Storage::new(path);
        let after = s.snapshot().unwrap();
        if phase == "after_mutation_commit" {
            assert_eq!(after.0.day_plans.len(), 1);
            assert!(s.save_day_plan(r).unwrap().replayed);
        } else {
            assert_eq!(after, before);
        }
    }
    for phase in [
        "after_migration_backup",
        "during_migration_rebuild",
        "before_migration_commit",
    ] {
        let dir = tempfile::tempdir_in(".").unwrap();
        let path = dir.path().join("data").join("cue.sqlite3");
        let (_, task, _, _) = v2_fixture(&path);
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "m3_tests::m3_crash_worker"])
            .env("CUE_M3_CRASH_DB", &path)
            .env("CUE_M3_CRASH_PHASE", phase)
            .output()
            .unwrap();
        assert!(result.status.success(), "{phase}");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        database::verify_schema(&conn, 2).unwrap();
        drop(conn);
        let mut s = Storage::new(path);
        assert_eq!(s.detail(task).unwrap().task.title, "Edited title");
    }
}

#[test]
fn review_candidate_order_puts_dated_before_undated_and_preserves_plan_positions_and_project_names()
{
    let (_dir, mut s) = fixture();
    let undated_wait = capture(&mut s, "Undated waiting");
    let later_wait = capture(&mut s, "Later waiting");
    let early_wait = capture(&mut s, "Early waiting");
    for (t, f) in [
        (&undated_wait, None),
        (&later_wait, Some("2026-12-20")),
        (&early_wait, Some("2026-12-01")),
    ] {
        let mut e = t.editable();
        e.work_mode = WorkMode::Waiting;
        e.waiting_reason = Some("Blocked".into());
        e.follow_up_on = f.map(str::to_string);
        let r = edit(&mut s, t, e);
        s.update(r).unwrap();
    }
    let undated_someday = capture(&mut s, "Undated someday");
    let dated_someday = capture(&mut s, "Dated someday");
    for (t, due) in [
        (&undated_someday, None),
        (&dated_someday, Some("2026-12-09")),
    ] {
        let mut e = t.editable();
        e.work_mode = WorkMode::Someday;
        e.due_on = due.map(str::to_string);
        let r = edit(&mut s, t, e);
        s.update(r).unwrap();
    }
    let first_carry = capture(&mut s, "Carry pos 0 (older capture)");
    let second_carry = capture(&mut s, "Carry pos 1 (newer capture)");
    let r = save(
        &mut s,
        "2020-01-01",
        vec![entry(&first_carry, false), entry(&second_carry, false)],
        None,
    );
    s.save_day_plan(r).unwrap();
    let epoch = s.catalog().unwrap().epoch;
    for (id, name) in [
        ("ffffffff-ffff-4fff-8fff-ffffffffffff", "Alpha project"),
        ("00000000-0000-4000-8000-000000000099", "Beta project"),
    ] {
        s.save_entity(
            SaveEntityRequest {
                operation_id: Uuid::new_v4().to_string(),
                request_epoch: epoch.clone(),
                id: id.into(),
                name: name.into(),
                expected_revision: None,
            },
            false,
        )
        .unwrap();
    }
    let weekly = start(&mut s, ReviewKind::Weekly);
    let waiting = read_review(&mut s, &weekly, 2);
    let wait_ids: Vec<_> = waiting
        .candidates
        .iter()
        .map(|c| c.entity_id.as_str())
        .collect();
    assert_eq!(
        wait_ids,
        vec![
            early_wait.id.as_str(),
            later_wait.id.as_str(),
            undated_wait.id.as_str()
        ]
    );
    let someday = read_review(&mut s, &weekly, 4);
    let someday_ids: Vec<_> = someday
        .candidates
        .iter()
        .map(|c| c.entity_id.as_str())
        .collect();
    assert_eq!(
        someday_ids,
        vec![dated_someday.id.as_str(), undated_someday.id.as_str()]
    );
    let projects = read_review(&mut s, &weekly, 3);
    let project_names: Vec<_> = projects
        .candidates
        .iter()
        .map(|c| c.project.as_ref().unwrap().name.as_str())
        .collect();
    assert_eq!(project_names, vec!["Alpha project", "Beta project"]);
    let daily = start(&mut s, ReviewKind::Daily);
    let carryovers = read_review(&mut s, &daily, 0);
    let carry_ids: Vec<_> = carryovers
        .candidates
        .iter()
        .map(|c| c.entity_id.as_str())
        .collect();
    assert_eq!(
        carry_ids,
        vec![first_carry.id.as_str(), second_carry.id.as_str()]
    );
}

#[test]
fn someday_done_and_historical_followups_and_v2_merge_accounting_are_exact() {
    let (_dir, mut s) = fixture();
    let t = capture(&mut s, "Started to Someday Done");
    let mut e = t.editable();
    e.status = Status::InProgress;
    let r = edit(&mut s, &t, e);
    s.update(r).unwrap();
    let started = s.detail(t.id.clone()).unwrap().task.task;
    let mut e = started.editable();
    e.work_mode = WorkMode::Someday;
    e.status = Status::Done;
    let mut r = edit(&mut s, &started, e);
    r.confirm_stop_work = true;
    s.update(r).unwrap();
    let done = s.detail(t.id.clone()).unwrap().task.task;
    assert_eq!(done.work_mode, WorkMode::Someday);
    assert_eq!(done.status, Status::Done);
    assert!(done.completed_at.is_some());

    let done_wait = capture(&mut s, "Done waiting historical follow-up");
    let mut e = done_wait.editable();
    e.work_mode = WorkMode::Waiting;
    e.waiting_reason = Some("Past blocker".into());
    e.follow_up_on = Some("2026-12-01".into());
    e.status = Status::Done;
    let r = edit(&mut s, &done_wait, e);
    s.update(r).unwrap();
    let page = s
        .query_on(
            QueryRequest {
                view: View::All,
                project_id: None,
                query: String::new(),
                filters: Filters {
                    follow_up: FollowUp::Due,
                    ..Default::default()
                },
                sort: Sort::Newest,
                cursor: None,
            },
            "2026-12-07".into(),
        )
        .unwrap();
    assert!(page.tasks.is_empty());

    let mut bad = s.snapshot().unwrap().0;
    bad.day_plans
        .push(plan("2026-12-07", vec![entry(&done, false)], None));
    let mut raw: serde_json::Value = serde_json::from_slice(
        &serde_json::to_vec(&Backup {
            format: "cue.backup".into(),
            format_version: 2,
            exported_at: "2026-12-07T12:00:00.000Z".into(),
            source: Source {
                app_version: "0.1.0".into(),
                schema_version: 3,
            },
            data: bad,
        })
        .unwrap(),
    )
    .unwrap();
    let err = parse(&serde_json::to_vec(&raw).unwrap()).unwrap_err();
    assert_eq!(
        err.json_pointer.as_deref(),
        Some("/data/dayPlans/0/entries/0")
    );
    raw["data"]["dayPlans"] = serde_json::json!([]);
    raw["data"]["planningSettings"]["focusTarget"] = 0.into();
    let err = parse(&serde_json::to_vec(&raw).unwrap()).unwrap_err();
    assert_eq!(err.json_pointer.as_deref(), Some("/data/planningSettings"));

    // KeepLocal plan later altered by an assignment resolution must not undercount another unchanged plan.
    let a = capture(&mut s, "Task A");
    let b = capture(&mut s, "Task B");
    let r = save(&mut s, "2026-12-07", vec![entry(&a, false)], Some(60));
    s.save_day_plan(r).unwrap();
    let r = save(&mut s, "2026-12-09", vec![entry(&b, false)], Some(60));
    s.save_day_plan(r).unwrap();
    let mut incoming = s.snapshot().unwrap().0;
    incoming
        .day_plans
        .iter_mut()
        .find(|p| p.date == "2026-12-07")
        .unwrap()
        .budget_minutes = Some(90);
    incoming
        .day_plans
        .iter_mut()
        .find(|p| p.date == "2026-12-07")
        .unwrap()
        .entries
        .clear();
    incoming
        .day_plans
        .push(plan("2026-12-08", vec![entry(&a, false)], None));
    let (token, _) = preview(&mut s, incoming, Mode::Merge, Default::default());
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: Resolutions {
                plans: vec![PlanResolution {
                    date: "2026-12-07".into(),
                    choice: PlanChoice::KeepLocal,
                    plan: None,
                }],
                assignments: vec![AssignmentResolution {
                    task_id: a.id.clone(),
                    date: Some("2026-12-08".into()),
                    activate: false,
                }],
                ..Default::default()
            },
        })
        .unwrap();
    assert!(p.can_apply);
    assert_eq!(p.planning.plans.kept_local, 0);
    assert_eq!(p.planning.plans.updated, 1);
    assert_eq!(p.planning.plans.unchanged, 1);
}
