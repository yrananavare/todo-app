use super::*;
use crate::query::{BrowseRequest, Due, Filters, QueryRequest, Sort, View};
use rusqlite::{Connection, params};
use tempfile::TempDir;

fn fixture() -> (TempDir, Storage) {
    let temp = tempfile::tempdir_in(".").unwrap();
    let mut s = Storage::new(temp.path().join("data").join("cue.sqlite3"));
    s.catalog().unwrap();
    (temp, s)
}
fn uuid() -> String {
    Uuid::new_v4().to_string()
}
fn capture(s: &mut Storage, title: &str) -> (CreateRequest, TaskDetail) {
    let epoch = s.catalog().unwrap().epoch;
    let r = CreateRequest {
        operation_id: uuid(),
        request_epoch: epoch,
        title: title.into(),
    };
    s.create_v2(r.clone()).unwrap();
    let t = s.detail(r.operation_id.clone()).unwrap().task.task;
    (r, t)
}
fn update(s: &mut Storage, t: &TaskDetail, edit: EditableTask) -> UpdateRequest {
    let c = s.catalog().unwrap();
    UpdateRequest {
        operation_id: uuid(),
        request_epoch: c.epoch,
        id: t.id.clone(),
        expected_revision: t.revision,
        expected_catalog_generation: c.generation,
        task: edit,
        complete_remaining_subtasks: false,
        reopen_for_checklist: false,
        confirm_stop_work: false,
        confirm_unplan: false,
        plan_guard: None,
    }
}
fn selected(s: &mut Storage, data: Dataset) -> String {
    let (_, bytes) = serialize(data).unwrap();
    match s.select_bytes(bytes, "fixture.cue.json".into()).unwrap() {
        SelectionResult::Selected { token, .. } => token,
        _ => unreachable!(),
    }
}
fn apply_request(p: &ImportPreview) -> ApplyRequest {
    ApplyRequest {
        operation_id: uuid(),
        request_epoch: p.epoch.clone(),
        plan_id: p.plan_id.clone(),
        expected_generation: p.generation,
        replace_confirmation: if p.mode == Mode::Replace {
            Some("REPLACE".into())
        } else {
            None
        },
    }
}
fn query(view: View) -> QueryRequest {
    QueryRequest {
        view,
        project_id: None,
        query: String::new(),
        filters: Filters {
            statuses: vec![],
            importances: vec![],
            project_ids: vec![],
            no_project: false,
            tag_ids: vec![],
            due: Due::Any,
            ..Filters::default()
        },
        sort: Sort::Newest,
        cursor: None,
    }
}

#[test]
fn browse_shares_one_validated_snapshot_with_catalog_and_off_page_detail() {
    let (_temp, mut s) = fixture();
    let (_, first) = capture(&mut s, "First task");
    let (_, second) = capture(&mut s, "Second task");
    let expected_catalog = s.catalog().unwrap();
    let mut request = query(View::All);
    request.query = "First".into();
    let expected_page = s.query(request.clone()).unwrap();
    s.snapshot_reads = 0;
    let result = s
        .browse(BrowseRequest {
            query: request,
            detail_id: Some(second.id.clone()),
        })
        .unwrap();
    assert_eq!(s.snapshot_reads, 1);
    assert_eq!(result.page.tasks[0].id, first.id);
    assert_eq!(result.detail.unwrap().task, second);
    assert_eq!(
        serde_json::to_value(result.page).unwrap(),
        serde_json::to_value(expected_page).unwrap()
    );
    assert_eq!(
        serde_json::to_value(result.catalog).unwrap(),
        serde_json::to_value(expected_catalog).unwrap()
    );
    let without_detail = s
        .browse(BrowseRequest {
            query: query(View::All),
            detail_id: None,
        })
        .unwrap();
    assert!(without_detail.detail.is_none());
    assert_eq!(s.snapshot_reads, 2);
}

#[test]
fn browse_rereads_external_changes_and_rejects_corruption_outside_the_page() {
    let (_temp, mut s) = fixture();
    let (_, first) = capture(&mut s, "First task");
    let (_, second) = capture(&mut s, "Second task");
    let external = Connection::open(&s.path).unwrap();
    external
        .execute(
            "UPDATE tasks SET title = 'Externally changed' WHERE id = ?1",
            [&first.id],
        )
        .unwrap();
    let result = s
        .browse(BrowseRequest {
            query: query(View::All),
            detail_id: Some(first.id.clone()),
        })
        .unwrap();
    assert_eq!(result.detail.unwrap().title, "Externally changed");
    external
        .execute(
            "UPDATE tasks SET notes = ?1 WHERE id = ?2",
            params!["bad\0", second.id],
        )
        .unwrap();
    let mut request = query(View::All);
    request.query = "Externally changed".into();
    assert_eq!(
        s.browse(BrowseRequest {
            query: request,
            detail_id: None,
        })
        .unwrap_err()
        .code,
        "DATABASE_INVALID_DATA"
    );
}

#[test]
fn borrowed_graph_validation_preserves_canonicality_and_tag_order() {
    let mut t = TaskDetail::capture(uuid(), "Valid title".into(), 1);
    t.tag_ids = vec![uuid(), uuid()];
    t.tag_ids.sort();
    t.tag_ids.reverse();
    t.subtasks = vec![ChecklistItem {
        id: uuid(),
        title: "Valid child".into(),
        completed: false,
    }];
    let original = t.clone();
    t.validate().unwrap();
    assert_eq!(t, original);
    for kind in [
        "title", "notes", "child", "tags", "children", "done", "date", "time",
    ] {
        let mut invalid = t.clone();
        match kind {
            "title" => invalid.title = " padded title ".into(),
            "notes" => invalid.notes = "CRLF\r\n".into(),
            "child" => invalid.subtasks[0].title = " padded child ".into(),
            "tags" => invalid.tag_ids.push(invalid.tag_ids[0].clone()),
            "children" => invalid.subtasks.push(invalid.subtasks[0].clone()),
            "done" => {
                invalid.status = Status::Done;
                invalid.completed_at = Some(timestamp());
            }
            "date" => invalid.due_on = Some("2026-02-30".into()),
            "time" => invalid.updated_at = "2026-12-06T00:00:00Z".into(),
            _ => unreachable!(),
        }
        assert!(invalid.validate().is_err(), "{kind}");
    }
}

#[test]
fn hot_path_queries_revalidate_external_edits_and_invalid_unmatched_rows() {
    let (_tmp, mut s) = fixture();
    let (r, t) = capture(&mut s, "External changes");
    let external = rusqlite::Connection::open(&s.path).unwrap();
    external
        .execute(
            "UPDATE tasks SET notes='external Unicode Straße' WHERE id=?1",
            [&t.id],
        )
        .unwrap();
    let mut q = query(View::All);
    q.query = "STRASSE".into();
    assert_eq!(s.query_on(q, "2026-12-06".into()).unwrap().total, 1);
    let mut q = query(View::All);
    q.query = "never matches this row".into();
    for sql in [
        "UPDATE tasks SET notes='noncanonical' || char(13)",
        "UPDATE tasks SET title=' padded title '",
        "UPDATE tasks SET due_on='2026-02-30'",
    ] {
        external.execute_batch(sql).unwrap();
        assert_eq!(
            s.query_on(q.clone(), "2026-12-06".into()).unwrap_err().code,
            "DATABASE_INVALID_DATA"
        );
        external
            .execute("UPDATE tasks SET title=?1,notes='',due_on=NULL", [&t.title])
            .unwrap();
    }
    external
        .execute_batch(
            "PRAGMA ignore_check_constraints=ON; UPDATE tasks SET status='unknown_status'",
        )
        .unwrap();
    assert_eq!(
        s.query_on(q, "2026-12-06".into()).unwrap_err().code,
        "DATABASE_INVALID_DATA"
    );
    let create = CreateRequest {
        operation_id: uuid(),
        request_epoch: r.request_epoch,
        title: "Must not write".into(),
    };
    assert_eq!(
        s.create_v2(create).unwrap_err().code,
        "DATABASE_INVALID_DATA"
    );
    let count: i64 = external
        .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
#[ignore = "bounded optimized native profiling; run explicitly with --release --ignored"]
fn profile_native_10k_hot_paths() {
    use std::{hint::black_box, time::Instant};
    let (_tmp, mut s) = fixture();
    let mut data = Dataset::default();
    for i in 0..32 {
        data.projects.push(Entity {
            id: uuid(),
            name: format!("Project {i}"),
            revision: 1,
            created_at: timestamp(),
            updated_at: timestamp(),
        });
    }
    for i in 0..64 {
        data.tags.push(Entity {
            id: uuid(),
            name: format!("Tag {i}"),
            revision: 1,
            created_at: timestamp(),
            updated_at: timestamp(),
        });
    }
    for i in 0..10_000 {
        let mut t = TaskDetail::capture(uuid(), format!("Review Straße task {i}"), i + 1);
        t.notes = "Unicode é İ 中文 notes for literal search and stored validation.".repeat(2);
        t.project_id = Some(data.projects[i as usize % 32].id.clone());
        t.tag_ids = vec![data.tags[i as usize % 64].id.clone()];
        t.due_on = Some(
            if i % 2 == 0 {
                "2026-12-05"
            } else {
                "2026-12-07"
            }
            .into(),
        );
        t.subtasks = (0..3)
            .map(|j| ChecklistItem {
                id: uuid(),
                title: format!("Checklist child {j}"),
                completed: i % 3 == 0,
            })
            .collect();
        if i % 3 == 0 {
            t.status = Status::Done;
            t.completed_at = Some(timestamp());
        }
        if i % 11 == 0 {
            t.archived_at = Some(timestamp());
        }
        if i % 13 == 0 {
            t.trashed_at = Some(timestamp());
        }
        data.tasks.push(t);
    }
    let conn = s.ensure_open().unwrap();
    database::transaction(conn, || {
        database::write_diff(conn, &Dataset::default(), &data)
    })
    .unwrap();
    let epoch = s.catalog().unwrap().epoch;
    let mut metrics: std::collections::BTreeMap<&str, Vec<f64>> = Default::default();
    for sample in 0..35 {
        let mut measure = |name, elapsed: std::time::Duration| {
            if sample >= 5 {
                metrics
                    .entry(name)
                    .or_default()
                    .push(elapsed.as_secs_f64() * 1000.0);
            }
        };
        let start = Instant::now();
        black_box(&data).validate().unwrap();
        measure("graphValidation", start.elapsed());
        let start = Instant::now();
        black_box(database::read_dataset(s.ensure_open().unwrap()).unwrap());
        measure("readAndValidate", start.elapsed());
        let start = Instant::now();
        black_box(s.query_on(query(View::All), "2026-12-06".into()).unwrap());
        measure("queryAll", start.elapsed());
        let start = Instant::now();
        let mut q = query(View::All);
        q.query = "STRASSE".into();
        black_box(s.query_on(q, "2026-12-06".into()).unwrap());
        measure("querySearch", start.elapsed());
        let start = Instant::now();
        black_box(
            s.create_v2(CreateRequest {
                operation_id: uuid(),
                request_epoch: epoch.clone(),
                title: "Profile capture".into(),
            })
            .unwrap(),
        );
        measure("capture", start.elapsed());
    }
    let result: serde_json::Map<String, Value> = metrics
        .into_iter()
        .map(|(name, mut samples)| {
            samples.sort_by(f64::total_cmp);
            (
                name.into(),
                serde_json::json!({
                    "medianMs": samples[15], "p95Ms": samples[28], "samples": samples.len()
                }),
            )
        })
        .collect();
    println!("NATIVE_PROFILE {}", Value::Object(result));
}

#[test]
fn backup_parser_accepts_exact_integral_decimal_and_exponent_forms() {
    let mut data = Dataset::default();
    let mut task = TaskDetail::capture(uuid(), "Literal 1.0 \"1e0\" 中文".into(), 1);
    task.notes = "Backslash \\ and exponent 1e999999".into();
    data.projects.push(Entity {
        id: uuid(),
        name: "Project".into(),
        revision: 1,
        created_at: timestamp(),
        updated_at: timestamp(),
    });
    data.tags.push(Entity {
        id: uuid(),
        name: "Tag".into(),
        revision: 1,
        created_at: timestamp(),
        updated_at: timestamp(),
    });
    task.project_id = Some(data.projects[0].id.clone());
    task.tag_ids.push(data.tags[0].id.clone());
    data.tasks.push(task);
    let (backup, _) = serialize(data.clone()).unwrap();
    let canonical = serde_json::to_string(&backup).unwrap();
    for lexical in [
        "1.0".to_string(),
        "1e0".into(),
        "1E+0000".into(),
        "10e-1".into(),
        "0.000001e6".into(),
        "0.1e1".into(),
        format!("1{}e-64", "0".repeat(64)),
        format!("1.{}", "0".repeat(128)),
    ] {
        let text = canonical
            .replace("\"formatVersion\":2", "\"formatVersion\":20e-1")
            .replace("\"schemaVersion\":3", "\"schemaVersion\":30e-1")
            .replace("\"captureOrder\":1", &format!("\"captureOrder\":{lexical}"))
            .replace("\"revision\":1", &format!("\"revision\":{lexical}"));
        assert_eq!(parse(text.as_bytes()).unwrap().data, data, "{lexical}");
    }
    for lexical in [
        "9007199254740991.0",
        "90071992547409910e-1",
        "9007199254740991000e-3",
    ] {
        let text = canonical
            .replace("\"captureOrder\":1", &format!("\"captureOrder\":{lexical}"))
            .replace("\"revision\":1", &format!("\"revision\":{lexical}"));
        let parsed = parse(text.as_bytes()).unwrap();
        assert_eq!(parsed.data.tasks[0].capture_order, MAX_SAFE);
        assert_eq!(parsed.data.tasks[0].revision, MAX_SAFE);
        assert_eq!(parsed.data.projects[0].revision, MAX_SAFE);
        assert_eq!(parsed.data.tags[0].revision, MAX_SAFE);
    }
    for version in ["2.0", "2e0", "20e-1", "0.2e1"] {
        assert_eq!(
            parse(
                canonical
                    .replace(
                        "\"formatVersion\":2",
                        &format!("\"formatVersion\":{version}")
                    )
                    .as_bytes()
            )
            .unwrap()
            .data,
            data
        );
    }
    let too_new = canonical.replace("\"formatVersion\":2", "\"formatVersion\":3.0");
    assert_eq!(
        parse(too_new.as_bytes()).unwrap_err().code,
        "BACKUP_TOO_NEW"
    );
    let duplicate = canonical.replace(
        "\"formatVersion\":2",
        "\"formatVersion\":2.0,\"formatVersion\":2e0",
    );
    assert_eq!(
        parse(duplicate.as_bytes()).unwrap_err().code,
        "BACKUP_DUPLICATE_KEY"
    );
}

#[test]
fn backup_parser_rejects_fractional_overflow_and_invalid_number_tokens() {
    let mut data = Dataset::default();
    data.tasks
        .push(TaskDetail::capture(uuid(), "Exact numbers".into(), 1));
    let (backup, _) = serialize(data).unwrap();
    let canonical = serde_json::to_string(&backup).unwrap();
    for lexical in [
        "1.0000000000000001",
        "0.99999999999999999",
        "9007199254740991.1",
        "9007199254740992",
        "9007199254740992.0",
        "90071992547409920e-1",
        "9223372036854775808",
        "1e99999999999999999999999",
        "1e-99999999999999999999999",
        "0e99999999999999999999999",
        "-0.0",
        "-1e0",
        "01",
        "1.",
        ".1",
        "1e",
        "1e+",
        "--1",
        "+1",
    ] {
        let text = canonical.replace("\"revision\":1", &format!("\"revision\":{lexical}"));
        assert!(parse(text.as_bytes()).is_err(), "{lexical}");
    }
}

#[test]
fn lexical_integer_backups_import_atomically_and_export_canonical_integers() {
    for (lexical, expected) in [
        ("1.0", 1),
        ("1e0", 1),
        ("100e-2", 1),
        ("0.000001e6", 1),
        ("9007199254740991.0", MAX_SAFE),
    ] {
        let (tmp, mut s) = fixture();
        capture(&mut s, "Original dataset");
        let mut incoming = Dataset::default();
        incoming.tasks.push(TaskDetail::capture(
            uuid(),
            "Imported 1.0 and 1e0".into(),
            1,
        ));
        let (backup, _) = serialize(incoming.clone()).unwrap();
        let canonical = serde_json::to_string(&backup).unwrap();
        let text = canonical
            .replace("\"formatVersion\":2", "\"formatVersion\":2.0")
            .replace("\"schemaVersion\":3", "\"schemaVersion\":3e0")
            .replace("\"captureOrder\":1", &format!("\"captureOrder\":{lexical}"))
            .replace("\"revision\":1", &format!("\"revision\":{lexical}"));
        incoming.tasks[0].capture_order = expected;
        incoming.tasks[0].revision = expected;
        incoming.planning_settings.revision = expected;
        let path = tmp.path().join("integral.cue.json");
        fs::write(&path, text).unwrap();
        let token = match s
            .select_bytes(read_bounded(&path).unwrap(), "integral.cue.json".into())
            .unwrap()
        {
            SelectionResult::Selected { token, .. } => token,
            _ => unreachable!(),
        };
        let p = s
            .preview(PreviewRequest {
                token,
                mode: Mode::Replace,
                resolutions: Resolutions::default(),
            })
            .unwrap();
        let ack = s.apply(apply_request(&p)).unwrap();
        assert!(ack.recovery_copy_id.is_some());
        let (stored, _, _) = s.snapshot().unwrap();
        assert_eq!(stored, incoming);
        let (_, exported) = serialize(stored.clone()).unwrap();
        let export = String::from_utf8(exported.clone()).unwrap();
        assert!(export.contains("\"formatVersion\": 2,"));
        assert!(export.contains(&format!("\"captureOrder\": {expected},")));
        assert!(export.contains(&format!("\"revision\": {expected},")));
        assert_eq!(parse(&exported).unwrap().data, incoming);
        let copies = s.recoveries().unwrap().copies.len();
        for invalid in [
            "1.0000000000000001",
            "9007199254740992.0",
            "1e999999999999999999",
        ] {
            let text = canonical.replace("\"revision\":1", &format!("\"revision\":{invalid}"));
            fs::write(&path, text).unwrap();
            assert!(
                s.select_bytes(read_bounded(&path).unwrap(), "invalid.cue.json".into())
                    .is_err()
            );
            assert_eq!(s.snapshot().unwrap().0, stored);
            assert_eq!(s.recoveries().unwrap().copies.len(), copies);
        }
    }
}

#[test]
fn native_due_windows_and_upcoming_ignore_incompatible_sorts() {
    for (date, past, tomorrow, seventh, later) in [
        (
            "2028-02-25",
            "2028-02-24",
            "2028-02-26",
            "2028-03-03",
            Some("2028-03-04"),
        ),
        (
            "2026-12-28",
            "2026-12-27",
            "2026-12-29",
            "2027-01-04",
            Some("2027-01-05"),
        ),
        ("9999-12-29", "9999-12-28", "9999-12-30", "9999-12-31", None),
    ] {
        let (_tmp, mut s) = fixture();
        let mut data = Dataset::default();
        for (title, due) in [
            ("past", Some(past)),
            ("today", Some(date)),
            ("tomorrow", Some(tomorrow)),
            ("seventh", Some(seventh)),
            ("later", later),
            ("none", None),
            ("done", Some(tomorrow)),
            ("archived", Some(tomorrow)),
            ("trashed", Some(tomorrow)),
            ("seventh tie", Some(seventh)),
        ] {
            let mut t = TaskDetail::capture(uuid(), title.into(), data.tasks.len() as i64 + 1);
            t.due_on = due.map(str::to_string);
            match title {
                "done" => {
                    t.status = Status::Done;
                    t.completed_at = Some(timestamp());
                }
                "archived" => t.archived_at = Some(timestamp()),
                "trashed" => t.trashed_at = Some(timestamp()),
                _ => (),
            }
            data.tasks.push(t);
        }
        let conn = s.ensure_open().unwrap();
        database::transaction(conn, || {
            database::write_diff(conn, &Dataset::default(), &data)
        })
        .unwrap();
        let mut q = query(View::All);
        q.filters.due = Due::NextSeven;
        let page = s.query_on(q, date.into()).unwrap();
        assert_eq!(
            page.tasks
                .iter()
                .map(|t| t.title.as_str())
                .collect::<Vec<_>>(),
            ["seventh tie", "done", "seventh", "tomorrow"]
        );
        let mut q = query(View::All);
        q.filters.due = Due::Later;
        let page = s.query_on(q, date.into()).unwrap();
        assert_eq!(page.total, usize::from(later.is_some()));
        for sort in [
            Sort::Newest,
            Sort::Oldest,
            Sort::Importance,
            Sort::Title,
            Sort::Due,
        ] {
            let mut q = query(View::Upcoming);
            q.sort = sort;
            let page = s.query_on(q, date.into()).unwrap();
            let mut titles = vec!["past", "today", "tomorrow", "seventh tie", "seventh"];
            if later.is_some() {
                titles.push("later");
            }
            assert_eq!(
                page.tasks
                    .iter()
                    .map(|t| t.title.as_str())
                    .collect::<Vec<_>>(),
                titles
            );
        }
    }
}

#[test]
fn taxonomy_conflicts_expose_original_records_and_linked_task_impact() {
    for tag in [false, true] {
        for collision in [false, true] {
            let (_tmp, mut s) = fixture();
            let original = Entity {
                id: uuid(),
                name: "Local group".into(),
                revision: 2,
                created_at: "2020-01-01T00:00:00.000Z".into(),
                updated_at: "2020-01-02T00:00:00.000Z".into(),
            };
            let mut before = Dataset::default();
            if tag {
                before.tags.push(original.clone());
            } else {
                before.projects.push(original.clone());
            }
            for title in ["open", "done", "archived", "trashed"] {
                let mut t =
                    TaskDetail::capture(uuid(), title.into(), before.tasks.len() as i64 + 1);
                if tag {
                    t.tag_ids.push(original.id.clone());
                } else {
                    t.project_id = Some(original.id.clone());
                }
                match title {
                    "done" => {
                        t.status = Status::Done;
                        t.completed_at = Some(timestamp());
                    }
                    "archived" => t.archived_at = Some(timestamp()),
                    "trashed" => t.trashed_at = Some(timestamp()),
                    _ => (),
                }
                before.tasks.push(t);
            }
            let conn = s.ensure_open().unwrap();
            database::transaction(conn, || {
                database::write_diff(conn, &Dataset::default(), &before)
            })
            .unwrap();
            let mut incoming = before.clone();
            let entity = if tag {
                &mut incoming.tags[0]
            } else {
                &mut incoming.projects[0]
            };
            if collision {
                entity.id = uuid();
            } else {
                entity.name = "Incoming name".into();
            }
            entity.revision = 8;
            entity.updated_at = "2026-12-06T00:00:00.000Z".into();
            let incoming_entity = entity.clone();
            incoming.tasks.pop();
            for t in &mut incoming.tasks {
                if tag {
                    t.tag_ids = vec![incoming_entity.id.clone()];
                } else {
                    t.project_id = Some(incoming_entity.id.clone());
                }
            }
            let token = selected(&mut s, incoming);
            let p = s
                .preview(PreviewRequest {
                    token,
                    mode: Mode::Merge,
                    resolutions: Resolutions::default(),
                })
                .unwrap();
            let conflict = p
                .conflicts
                .iter()
                .find(|c| c.kind == if tag { "tag" } else { "project" })
                .unwrap();
            let local = conflict.local_group.as_ref().unwrap();
            let source = conflict.incoming_group.as_ref().unwrap();
            assert_eq!(
                (
                    &local.id,
                    &local.name,
                    local.revision,
                    &local.created_at,
                    &local.updated_at
                ),
                (
                    &original.id,
                    &original.name,
                    original.revision,
                    &original.created_at,
                    &original.updated_at
                )
            );
            assert_eq!(
                (
                    local.affected_tasks,
                    local.open_tasks,
                    local.completed_tasks
                ),
                (4, 1, 1)
            );
            assert_eq!(
                (
                    &source.id,
                    &source.name,
                    source.revision,
                    &source.updated_at
                ),
                (
                    &incoming_entity.id,
                    &incoming_entity.name,
                    8,
                    &incoming_entity.updated_at
                )
            );
            assert_eq!(
                (
                    source.affected_tasks,
                    source.open_tasks,
                    source.completed_tasks
                ),
                (3, 1, 1)
            );
            assert!(conflict.local_task.is_none() && conflict.incoming_task.is_none());
        }
    }
}

#[test]
fn ipc_examples_use_actual_flat_request_and_response_types() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("ipc-contract.json");
    let contract: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let e = &contract["examples"];
    let request = |key: &str| e[key]["request"].clone();
    let _: UpdateRequest = serde_json::from_value(request("update_task")).unwrap();
    let _: LifecycleRequest = serde_json::from_value(request("set_task_lifecycle")).unwrap();
    let _: RemoveEntityRequest = serde_json::from_value(request("remove_project")).unwrap();
    let _: ApplyRequest = serde_json::from_value(request("apply_import")).unwrap();
    let _: PreviewRequest = serde_json::from_value(request("preview_import")).unwrap();
    let example_task = e["get_task_response"]["task"].clone();
    let mut stored_task = example_task.clone();
    let fields = stored_task.as_object_mut().unwrap();
    let planned_on = fields.remove("plannedOn").unwrap();
    let plan_revision = fields.remove("planRevision").unwrap();
    let view = TaskView {
        task: serde_json::from_value(stored_task).unwrap(),
        planned_on: serde_json::from_value(planned_on).unwrap(),
        plan_revision: serde_json::from_value(plan_revision).unwrap(),
    };
    assert_eq!(serde_json::to_value(view).unwrap(), example_task);
    let ack: MutationAck = serde_json::from_value(e["apply_import_response"].clone()).unwrap();
    assert_eq!(
        ack.recovery_copy_id.as_deref(),
        Some("00000000-0000-4000-8000-000000000013")
    );
    assert!(
        serde_json::from_value::<UpdateRequest>(serde_json::json!({
            "context": {"operationId": uuid(), "requestEpoch": uuid()},
            "version": {"id": uuid(), "expectedRevision": 1}
        }))
        .is_err()
    );
}

#[test]
fn final_taxonomy_names_allow_reviewed_swaps_and_explicit_tag_convergence() {
    for reuse in [false, true] {
        let (_tmp, mut s) = fixture();
        let epoch = s.catalog().unwrap().epoch;
        let a = uuid();
        let b = uuid();
        for (id, name) in [(&a, "A"), (&b, "B")] {
            s.save_entity(
                SaveEntityRequest {
                    operation_id: uuid(),
                    request_epoch: epoch.clone(),
                    id: id.clone(),
                    name: name.into(),
                    expected_revision: None,
                },
                true,
            )
            .unwrap();
        }

        let (_, t) = capture(&mut s, "mapped tags");
        let mut edit = t.editable();
        edit.tag_ids = vec![a.clone()];
        let r = update(&mut s, &t, edit);
        s.update(r).unwrap();
        let before = s.snapshot().unwrap().0;
        let mut incoming = before.clone();
        for e in &mut incoming.tags {
            e.name = if e.id == a { "B" } else { "A" }.into();
        }
        incoming.tasks[0].tag_ids = vec![a.clone(), b.clone()];
        let token = selected(&mut s, incoming);
        let p = s
            .preview(PreviewRequest {
                token: token.clone(),
                mode: Mode::Merge,
                resolutions: Resolutions::default(),
            })
            .unwrap();
        assert!(!p.can_apply);
        assert_eq!(p.conflicts.iter().filter(|c| c.kind == "tag").count(), 2);
        let resolutions = Resolutions {
            tasks: if reuse {
                vec![]
            } else {
                vec![TaskResolution {
                    id: t.id.clone(),
                    choice: Choice::UseBackup,
                }]
            },
            tags: [&a, &b]
                .iter()
                .map(|id| GroupResolution {
                    id: (*id).clone(),
                    choice: if reuse {
                        Choice::Reuse
                    } else {
                        Choice::UseBackup
                    },
                    target_id: if reuse { Some(a.clone()) } else { None },
                    name: None,
                })
                .collect(),
            projects: vec![],
            ..Resolutions::default()
        };
        let p = s
            .preview(PreviewRequest {
                token,
                mode: Mode::Merge,
                resolutions,
            })
            .unwrap();
        assert!(p.can_apply);
        s.apply(apply_request(&p)).unwrap();
        let after = s.snapshot().unwrap().0;
        if reuse {
            assert_eq!(after, before);
        } else {
            assert_eq!(after.tasks[0].tag_ids.len(), 2);
            assert!(after.tags.iter().all(|e| e.revision == 2));
        }
    }
}
#[test]
fn oversized_export_is_rejected_and_does_not_produce_an_unrestorable_file() {
    let mut data = Dataset::default();
    for i in 1..=2700 {
        let mut t = TaskDetail::capture(uuid(), "large notes".into(), i);
        t.notes = "n".repeat(10000);
        data.tasks.push(t);
    }
    assert_eq!(serialize(data).unwrap_err().code, "BACKUP_TOO_LARGE");
}
#[test]
fn orphan_intent_manifest_is_retained_and_database_failure_stays_unknown() {
    let (tmp, mut s) = fixture();
    capture(&mut s, "retained recovery snapshot");
    let before = s.snapshot().unwrap().0;
    let token = selected(&mut s, Dataset::default());
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    let r = apply_request(&p);
    let hash = database::fingerprint("apply_import", &r).unwrap();
    s.recovery(before, &r, &hash, p.generation).unwrap();
    fs::remove_file(
        tmp.path()
            .join("backups")
            .join("pre-import")
            .join(format!("{}.manifest.json", r.operation_id)),
    )
    .unwrap();
    let copies = s.recoveries().unwrap().copies;
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0].outcome, "notApplied");
    let path = s.path.clone();
    drop(s);
    fs::write(&path, b"corrupt database fixture").unwrap();
    let mut s = Storage::new(path.clone());
    let copies = s.recoveries().unwrap().copies;
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0].outcome, "unknown");
    assert!(copies[0].ack.is_none());
    assert_eq!(fs::read(path).unwrap(), b"corrupt database fixture");
}
#[test]
fn positive_counter_exhaustion_is_atomic_but_unchanged_saves_are_allowed() {
    for kind in ["revision", "order", "generation"] {
        let (_tmp, mut s) = fixture();
        let (_, t) = capture(&mut s, "boundary");
        let mut before = s.snapshot().unwrap().0;
        let conn = s.ensure_open().unwrap();
        if kind == "generation" {
            conn.execute("UPDATE dataset_meta SET generation=?1", [MAX_SAFE])
                .unwrap();
        } else {
            if kind == "revision" {
                before.tasks[0].revision = MAX_SAFE;
            } else {
                before.tasks[0].capture_order = MAX_SAFE;
            }
            let old = database::read_dataset(conn).unwrap();
            database::transaction(conn, || database::write_diff(conn, &old, &before)).unwrap();
        }
        let t = s.detail(t.id.clone()).unwrap().task;
        if kind == "order" {
            let epoch = s.catalog().unwrap().epoch;
            assert_eq!(
                s.create_v2(CreateRequest {
                    operation_id: uuid(),
                    request_epoch: epoch,
                    title: "overflow".into()
                })
                .unwrap_err()
                .code,
                "ORDER_EXHAUSTED"
            );
        } else {
            let unchanged = update(&mut s, &t, t.editable());
            assert!(matches!(
                s.update(unchanged).unwrap().effect,
                Effect::Task { changed: false, .. }
            ));
            let mut edit = t.editable();
            edit.title = "real change".into();
            let r = update(&mut s, &t, edit);
            assert_eq!(
                s.update(r).unwrap_err().code,
                if kind == "revision" {
                    "REVISION_EXHAUSTED"
                } else {
                    "GENERATION_EXHAUSTED"
                }
            );
        }
        assert_eq!(s.snapshot().unwrap().0, before);
    }
}
#[test]
fn use_backup_commit_timestamp_is_not_preview_time_and_conflict_contains_full_versions() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "local");
    let mut incoming = s.snapshot().unwrap().0;
    incoming.tasks[0].title = "incoming".into();
    incoming.tasks[0].notes = "complete incoming version".into();
    incoming.tasks[0].created_at = "2001-01-01T00:00:00.000Z".into();
    let token = selected(&mut s, incoming.clone());
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    assert_eq!(p.conflicts[0].local_task.as_ref(), Some(&t));
    assert_eq!(
        p.conflicts[0].incoming_task.as_ref(),
        Some(&incoming.tasks[0])
    );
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
    let preview_time = s.imports.plans[&p.plan_id].after.tasks[0]
        .updated_at
        .clone();
    std::thread::sleep(std::time::Duration::from_millis(10));
    let start = timestamp();
    s.apply(apply_request(&p)).unwrap();
    let current = s.detail(t.id).unwrap().task;
    assert!(current.updated_at >= start);
    assert_ne!(current.updated_at, preview_time);
    assert_eq!(current.created_at, incoming.tasks[0].created_at);
    assert_eq!(current.notes, incoming.tasks[0].notes);
}
#[test]
fn every_sort_reaches_all_1001_records_exactly_once_and_midnight_expires_cursors() {
    let (_tmp, mut s) = fixture();
    let mut data = Dataset::default();
    for order in 1..=1001 {
        let mut t = TaskDetail::capture(uuid(), format!("group {:02}", order % 11), order);
        t.created_at = "2000-01-01T00:00:00.000Z".into();
        t.updated_at = t.created_at.clone();
        t.due_on = if order % 4 == 0 {
            None
        } else {
            Some(format!("2024-02-{:02}", 1 + order % 29))
        };
        t.importance = match order % 4 {
            0 => Importance::None,
            1 => Importance::Low,
            2 => Importance::Medium,
            _ => Importance::High,
        };
        data.tasks.push(t);
    }
    let conn = s.ensure_open().unwrap();
    database::transaction(conn, || {
        database::write_diff(conn, &Dataset::default(), &data)
    })
    .unwrap();
    for sort in [
        Sort::Newest,
        Sort::Oldest,
        Sort::Due,
        Sort::Importance,
        Sort::Title,
    ] {
        let mut r = query(View::All);
        r.sort = sort;
        let mut ids = HashSet::new();
        let mut orders = Vec::new();
        loop {
            let p = s.query_on(r.clone(), "2024-02-29".into()).unwrap();
            assert_eq!(p.total, 1001);
            assert!(p.tasks.len() <= 100);
            for t in p.tasks {
                assert!(ids.insert(t.id));
                orders.push(t.capture_order);
            }
            match p.next_cursor {
                Some(c) => r.cursor = Some(c),
                None => break,
            }
        }
        assert_eq!(ids.len(), 1001);
        if r.sort == Sort::Newest {
            assert_eq!(orders[0], 1001);
            assert_eq!(orders[1000], 1);
        }
        if r.sort == Sort::Oldest {
            assert_eq!(orders[0], 1);
            assert_eq!(orders[1000], 1001);
        }
    }
    let mut r = query(View::Upcoming);
    r.cursor = s
        .query_on(r.clone(), "2024-02-29".into())
        .unwrap()
        .next_cursor;
    assert_eq!(
        s.query_on(r, "2024-03-01".into()).unwrap_err().code,
        "STALE_QUERY"
    );
}
#[test]
fn malformed_receipt_effects_and_semantically_changed_schema_fail_closed() {
    for bad_receipt in [true, false] {
        let (_tmp, mut s) = fixture();
        let (r, _) = capture(&mut s, "preserve");
        let path = s.path.clone();
        drop(s);
        let conn = rusqlite::Connection::open(&path).unwrap();
        if bad_receipt {
            let text: String = conn
                .query_row(
                    "SELECT result_json FROM operation_receipts WHERE operation_id=?1",
                    [&r.operation_id],
                    |r| r.get(0),
                )
                .unwrap();
            let mut json: Value = serde_json::from_str(&text).unwrap();
            json["effect"]["revision"] = 0.into();
            conn.execute(
                "UPDATE operation_receipts SET result_json=?1",
                [json.to_string()],
            )
            .unwrap();
        } else {
            let sql: String = conn
                .query_row(
                    "SELECT sql FROM sqlite_schema WHERE name='tasks'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            conn.execute_batch("PRAGMA writable_schema=ON").unwrap();
            conn.execute(
                "UPDATE sqlite_schema SET sql=?1 WHERE name='tasks'",
                [sql.replace("'todo'", "'TODO'")],
            )
            .unwrap();
        }
        drop(conn);
        let bytes = fs::read(&path).unwrap();
        let mut s = Storage::new(path.clone());
        assert_eq!(
            s.catalog().unwrap_err().code,
            if bad_receipt {
                "DATABASE_INVALID_DATA"
            } else {
                "SCHEMA_UNRECOGNIZED"
            }
        );
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
}
#[test]
fn ipc_requires_explicit_nullable_fields_and_json_safe_versions() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "strict IPC");
    let request = update(&mut s, &t, t.editable());
    for value in [0, -1, MAX_SAFE + 1] {
        let mut json = serde_json::to_value(&request).unwrap();
        json["expectedRevision"] = value.into();
        assert!(serde_json::from_value::<UpdateRequest>(json).is_err());
    }
    let mut json = serde_json::to_value(&request).unwrap();
    json["task"].as_object_mut().unwrap().remove("dueOn");
    assert!(serde_json::from_value::<UpdateRequest>(json).is_err());
    let mut json = serde_json::to_value(&request).unwrap();
    json["task"]["unexpected"] = true.into();
    assert!(serde_json::from_value::<UpdateRequest>(json).is_err());
    assert!(!valid_time("2000-01-01T00:00:60.000Z"));
    assert!(valid_time("0001-01-01T00:00:00.000Z"));
    let mut data = s.snapshot().unwrap().0;
    data.tasks[0].due_on = Some("2026-02-30".into());
    data.tasks[0].project_id = Some(uuid());
    let mut json = serde_json::to_value(serialize(s.snapshot().unwrap().0).unwrap().0).unwrap();
    json["data"] = serde_json::to_value(data).unwrap();
    let error = parse(&serde_json::to_vec(&json).unwrap()).unwrap_err();
    assert_eq!(error.json_pointer.as_deref(), Some("/data/tasks/0/dueOn"));
    assert_eq!(error.additional_issues, Some(1));
}
#[test]
fn receipt_replay_after_later_edit_and_restart_is_ack_not_snapshot() {
    let (_tmp, mut s) = fixture();
    let (create, t) = capture(&mut s, "original");
    let mut edit = t.editable();
    edit.title = "later".into();
    edit.notes = "line\r\nnext\rfinal".into();
    let r = update(&mut s, &t, edit);
    let saved = s.update(r.clone()).unwrap();
    assert_eq!(
        s.detail(t.id.clone()).unwrap().task.notes,
        "line\nnext\nfinal"
    );
    assert!(s.create_v2(create.clone()).unwrap().replayed);
    assert!(s.update(r.clone()).unwrap().replayed);
    let mut changed = r.clone();
    changed.task.title = "not intent".into();
    assert_eq!(s.update(changed).unwrap_err().code, "OPERATION_ID_CONFLICT");
    let path = s.path.clone();
    drop(s);
    let mut s = Storage::new(path);
    assert_eq!(
        s.update(r).unwrap().committed_generation,
        saved.committed_generation
    );
    assert_eq!(s.detail(t.id).unwrap().task.title, "later");
}
#[test]
fn checklist_completion_reopen_and_trash_preserve_lifecycle() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "check");
    let mut edit = t.editable();
    edit.due_on = Some("2028-02-29".into());
    edit.subtasks.push(ChecklistItem {
        id: uuid(),
        title: "child".into(),
        completed: false,
    });
    let request = update(&mut s, &t, edit);
    s.update(request).unwrap();
    let t = s.detail(t.id.clone()).unwrap().task;
    let epoch = s.catalog().unwrap().epoch;
    let mut r = StatusRequest {
        operation_id: uuid(),
        request_epoch: epoch.clone(),
        id: t.id.clone(),
        expected_revision: t.revision,
        status: Status::Done,
        complete_remaining_subtasks: false,
    };
    assert_eq!(
        s.set_status(r.clone()).unwrap_err().code,
        "INCOMPLETE_SUBTASKS"
    );
    r.complete_remaining_subtasks = true;
    s.set_status(r).unwrap();
    let t = s.detail(t.id.clone()).unwrap().task;
    assert!(t.completed_at.is_some() && t.subtasks[0].completed);
    let mut edit = t.editable();
    edit.subtasks[0].completed = false;
    let mut r = update(&mut s, &t, edit);
    assert_eq!(s.update(r.clone()).unwrap_err().code, "INCOMPLETE_SUBTASKS");
    r.reopen_for_checklist = true;
    s.update(r).unwrap();
    let mut t = s.detail(t.id.clone()).unwrap().task;
    assert_eq!(t.status, Status::Todo);
    assert!(t.completed_at.is_none());
    for action in [Lifecycle::Archive, Lifecycle::Trash, Lifecycle::Restore] {
        s.lifecycle(LifecycleRequest {
            operation_id: uuid(),
            request_epoch: epoch.clone(),
            id: t.id.clone(),
            expected_revision: t.revision,
            action,
        })
        .unwrap();
        t = s.detail(t.id.clone()).unwrap().task;
    }
    assert!(t.archived_at.is_some() && t.trashed_at.is_none());
    assert_eq!(t.due_on.as_deref(), Some("2028-02-29"));
    let path = s.path.clone();
    drop(s);
    assert_eq!(Storage::new(path).detail(t.id.clone()).unwrap().task, t);
}
#[test]
fn guards_noop_generation_and_unicode_names() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "x");
    let r = update(&mut s, &t, t.editable());
    let generation = s.catalog().unwrap().generation;
    assert!(matches!(
        s.update(r).unwrap().effect,
        Effect::Task { changed: false, .. }
    ));
    assert_eq!(s.catalog().unwrap().generation, generation);
    let (_, other) = capture(&mut s, "other");
    let mut r = update(&mut s, &t, t.editable());
    r.expected_catalog_generation = generation;
    assert_eq!(s.update(r).unwrap_err().code, "CATALOG_CHANGED");
    let epoch = s.catalog().unwrap().epoch;
    let id = uuid();
    s.save_entity(
        SaveEntityRequest {
            operation_id: uuid(),
            request_epoch: epoch.clone(),
            id: id.clone(),
            name: "Straße".into(),
            expected_revision: None,
        },
        false,
    )
    .unwrap();
    let r = SaveEntityRequest {
        operation_id: uuid(),
        request_epoch: epoch,
        id: uuid(),
        name: "STRASSE".into(),
        expected_revision: None,
    };
    assert_eq!(s.save_entity(r, false).unwrap_err().code, "NAME_CONFLICT");
    let mut r = update(&mut s, &other, other.editable());
    r.task.project_id = Some(uuid());
    assert_eq!(s.update(r).unwrap_err().code, "REFERENCE_MISSING");
}

#[test]
fn checklist_reopening_an_explicitly_open_draft_still_requires_consent() {
    for status in [Status::Todo, Status::InProgress] {
        let (_tmp, mut s) = fixture();
        let (_, t) = capture(&mut s, "Done parent");
        let epoch = s.catalog().unwrap().epoch;
        s.set_status(StatusRequest {
            operation_id: uuid(),
            request_epoch: epoch,
            id: t.id.clone(),
            expected_revision: t.revision,
            status: Status::Done,
            complete_remaining_subtasks: false,
        })
        .unwrap();
        let t = s.detail(t.id).unwrap().task;
        let before = s.snapshot().unwrap();
        let mut edit = t.editable();
        edit.status = status.clone();
        edit.subtasks.push(ChecklistItem {
            id: uuid(),
            title: "New incomplete item".into(),
            completed: false,
        });
        let mut request = update(&mut s, &t, edit);
        assert_eq!(
            s.update(request.clone()).unwrap_err().code,
            "INCOMPLETE_SUBTASKS"
        );
        assert_eq!(s.snapshot().unwrap(), before);
        request.reopen_for_checklist = true;
        s.update(request).unwrap();
        let saved = s.detail(t.id.clone()).unwrap().task;
        assert_eq!(saved.status, status);
        assert_eq!(saved.completed_at, None);
        assert_eq!(saved.revision, t.revision + 1);
    }
}

#[test]
fn preview_revisions_revoke_old_plans_but_not_committed_receipts() {
    let (_tmp, mut s) = fixture();
    capture(&mut s, "Keep local");
    let token = selected(&mut s, Dataset::default());
    let request = PreviewRequest {
        token,
        mode: Mode::Merge,
        resolutions: Resolutions::default(),
    };
    let first = s.preview(request.clone()).unwrap();
    let old_apply = apply_request(&first);
    let second = s.preview(request.clone()).unwrap();
    assert_eq!(s.imports.plans.len(), 1);
    assert_eq!(s.apply(old_apply).unwrap_err().code, "IMPORT_PLAN_INVALID");
    let applied = apply_request(&second);
    let ack = s.apply(applied.clone()).unwrap();
    s.preview(request.clone()).unwrap();
    let replay = s.apply(applied).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.committed_generation, ack.committed_generation);
    let mut invalid = request;
    invalid.resolutions.tasks.push(TaskResolution {
        id: uuid(),
        choice: Choice::UseBackup,
    });
    assert_eq!(
        s.preview(invalid).unwrap_err().code,
        "IMPORT_RESOLUTION_INVALID"
    );
    assert!(s.imports.plans.is_empty());
    assert_eq!(s.snapshot().unwrap().0.tasks.len(), 1);
}
#[test]
fn literal_unicode_search_views_filters_and_stable_pages() {
    let (_tmp, mut s) = fixture();
    let (mut data, _, _) = s.snapshot().unwrap();
    for i in 1..=1001 {
        let mut t = TaskDetail::capture(uuid(), format!("task {i}"), i);
        t.notes = "Straße %_ é İ".into();
        if i % 3 == 0 {
            t.status = Status::Done;
            t.completed_at = Some(timestamp());
        }
        if i % 5 == 0 {
            t.archived_at = Some(timestamp());
        }
        if i % 7 == 0 {
            t.trashed_at = Some(timestamp());
        }
        t.due_on = Some(
            if i % 2 == 0 {
                "2026-12-05"
            } else {
                "2026-12-06"
            }
            .into(),
        );
        data.tasks.push(t);
    }
    let conn = s.ensure_open().unwrap();
    database::transaction(conn, || {
        database::write_diff(conn, &Dataset::default(), &data)
    })
    .unwrap();
    let date = "2026-12-06".to_string();
    let mut q = query(View::All);
    q.query = "STRASSE %_ e\u{301}".into();
    let p = s.query_on(q.clone(), date.clone()).unwrap();
    assert!(p.total > 100);
    assert_eq!(
        p.view_totals.all,
        data.tasks
            .iter()
            .filter(|t| t.archived_at.is_none() && t.trashed_at.is_none())
            .count()
    );
    let total = p.total;
    let mut ids: Vec<_> = p.tasks.iter().map(|t| t.id.clone()).collect();
    q.cursor = p.next_cursor;
    while q.cursor.is_some() {
        let p = s.query_on(q.clone(), date.clone()).unwrap();
        ids.extend(p.tasks.iter().map(|t| t.id.clone()));
        q.cursor = p.next_cursor;
    }
    assert_eq!(ids.len(), total);
    assert_eq!(ids.iter().collect::<HashSet<_>>().len(), total);
    let mut q = query(View::All);
    q.filters.due = Due::Overdue;
    let p = s.query_on(q.clone(), date.clone()).unwrap();
    assert!(p.tasks.iter().all(|t| t.status != Status::Done));
    let first = s.query_on(query(View::All), date.clone()).unwrap();
    let mut q = query(View::All);
    q.cursor = first.next_cursor;
    assert_eq!(
        s.query_on(q, "2026-12-07".into()).unwrap_err().code,
        "STALE_QUERY"
    );
    let q = query(View::Trash);
    let p = s.query_on(q, date).unwrap();
    assert!(p.tasks.iter().all(|t| t.trashed_at.is_some()));
}
#[test]
fn parser_rejects_unknown_missing_keys_duplicates_depth_and_graph() {
    let (_tmp, mut s) = fixture();
    capture(&mut s, "valid");
    let (data, _, _) = s.snapshot().unwrap();
    let (_, bytes) = serialize(data).unwrap();
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(parse(&[vec![0xef, 0xbb, 0xbf], bytes.clone()].concat()).is_ok());
    for change in 0..8 {
        let mut v = value.clone();
        match change {
            0 => {
                v["extra"] = Value::Bool(true);
            }
            1 => {
                v["data"]["tasks"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("dueOn");
            }
            2 => {
                v["data"]["tasks"][0]["dueOn"] = "2026-02-30".into();
            }
            3 => {
                v["data"]["tasks"][0]["projectId"] = uuid().into();
            }
            4 => {
                v["data"]["tasks"][0]["title"] = " space ".into();
            }
            5 => {
                v["data"]["tasks"][0]["status"] = "done".into();
            }
            6 => {
                v["data"]["tasks"][0]["captureOrder"] = Value::from(MAX_SAFE + 1);
            }
            _ => {
                let t = v["data"]["tasks"][0].clone();
                v["data"]["tasks"].as_array_mut().unwrap().push(t);
            }
        }
        assert!(parse(&serde_json::to_vec(&v).unwrap()).is_err());
    }
    assert_eq!(
        parse(br#"{"formatVersion":1,"formatVersion":1}"#)
            .unwrap_err()
            .code,
        "BACKUP_DUPLICATE_KEY"
    );
    assert_eq!(
        parse(br#"{"formatVersion":3}"#).unwrap_err().code,
        "BACKUP_TOO_NEW"
    );
    assert!(parse(format!("{}0{}", "[".repeat(33), "]".repeat(33)).as_bytes()).is_err());
    assert!(parse(&[0xff]).is_err());
    assert_eq!(
        parse(&vec![b' '; MAX_BYTES + 1]).unwrap_err().code,
        "BACKUP_TOO_LARGE"
    );
}
#[test]
fn merge_replace_recovery_and_replay_after_restart() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "local");
    let (before, epoch, generation) = s.snapshot().unwrap();
    let mut incoming = before.clone();
    incoming.tasks[0].title = "backup".into();
    incoming
        .tasks
        .push(TaskDetail::capture(uuid(), "new".into(), 2));
    let token = selected(&mut s, incoming.clone());
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    assert!(!p.can_apply);
    assert_eq!(p.conflicts.len(), 1);
    assert_eq!(s.snapshot().unwrap().0, before);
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
    let r = apply_request(&p);
    let ack = s.apply(r.clone()).unwrap();
    assert_eq!(ack.result_epoch, epoch);
    assert_eq!(ack.committed_generation, generation + 1);
    assert_eq!(
        ack.recovery_copy_id.as_deref(),
        Some(r.operation_id.as_str())
    );
    assert_eq!(
        serde_json::to_value(&ack).unwrap()["recoveryCopyId"],
        r.operation_id
    );
    assert_eq!(s.detail(t.id.clone()).unwrap().task.title, "backup");
    let recovery = s.recoveries().unwrap().copies;
    assert_eq!(recovery.len(), 1);
    assert_eq!(recovery[0].reason, "pre_import");
    assert_eq!(recovery[0].outcome, "committed");
    assert_eq!(
        recovery[0].ack.as_ref().unwrap().recovery_copy_id,
        ack.recovery_copy_id
    );
    let recovered = parse(&read_bounded(Path::new(&recovery[0].path)).unwrap()).unwrap();
    assert_eq!(recovered.data, before);
    let (_, later) = capture(&mut s, "later");
    let token = selected(&mut s, incoming.clone());
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    let replace = apply_request(&p);
    let replaced = s.apply(replace.clone()).unwrap();
    assert_ne!(replaced.result_epoch, epoch);
    assert_eq!(s.snapshot().unwrap().0, incoming);
    assert!(s.apply(r.clone()).unwrap().replayed);
    assert_eq!(
        s.lifecycle(LifecycleRequest {
            operation_id: uuid(),
            request_epoch: epoch,
            id: later.id,
            expected_revision: later.revision,
            action: Lifecycle::Trash
        })
        .unwrap_err()
        .code,
        "STALE_DATASET"
    );
    let path = s.path.clone();
    drop(s);
    let mut s = Storage::new(path);
    assert!(s.apply(replace).unwrap().replayed);
    assert_eq!(s.recoveries().unwrap().copies.len(), 2);
    let replayed = s.apply(r.clone()).unwrap();
    assert!(replayed.replayed);
    assert_eq!(replayed.recovery_copy_id, ack.recovery_copy_id);
    match s
        .operation_status(OperationRequest {
            request_epoch: r.request_epoch,
            operation_id: r.operation_id,
        })
        .unwrap()
    {
        OperationStatus::Committed { ack: retained, .. } => {
            assert_eq!(retained.recovery_copy_id, ack.recovery_copy_id);
        }
        _ => panic!("committed import receipt was lost"),
    }
}
#[test]
fn immutable_selection_stale_preview_revocation_and_recovery_failure() {
    let (tmp, mut s) = fixture();
    capture(&mut s, "local");
    let (data, _, _) = s.snapshot().unwrap();
    let token = selected(&mut s, data);
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    capture(&mut s, "intervening");
    assert_eq!(s.apply(apply_request(&p)).unwrap_err().code, "STALE_IMPORT");
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    let before = s.snapshot().unwrap().0;
    fs::create_dir_all(tmp.path().join("backups")).unwrap();
    fs::write(tmp.path().join("backups").join("pre-import"), b"blocked").unwrap();
    assert_eq!(
        s.apply(apply_request(&p)).unwrap_err().code,
        "RECOVERY_COPY_FAILED"
    );
    assert_eq!(s.snapshot().unwrap().0, before);
    s.cancel(TokenRequest { token });
    assert_eq!(
        s.apply(apply_request(&p)).unwrap_err().code,
        "IMPORT_PLAN_INVALID"
    );
}
#[test]
fn taxonomy_explicit_reuse_and_rename_before_task_comparison() {
    let (_tmp, mut s) = fixture();
    let epoch = s.catalog().unwrap().epoch;
    let local = uuid();
    s.save_entity(
        SaveEntityRequest {
            operation_id: uuid(),
            request_epoch: epoch,
            id: local.clone(),
            name: "Café".into(),
            expected_revision: None,
        },
        true,
    )
    .unwrap();
    let foreign = uuid();
    let now = timestamp();
    let mut incoming = Dataset::default();
    incoming.tags.push(Entity {
        id: foreign.clone(),
        name: "CAFE\u{301}".into(),
        created_at: now.clone(),
        updated_at: now,
        revision: 9,
    });
    let mut t = TaskDetail::capture(uuid(), "tagged".into(), 99);
    t.tag_ids.push(foreign.clone());
    incoming.tasks.push(t.clone());
    let token = selected(&mut s, incoming);
    let p = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    assert!(!p.can_apply);
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: Resolutions {
                tags: vec![GroupResolution {
                    id: foreign,
                    choice: Choice::Reuse,
                    target_id: Some(local.clone()),
                    name: None,
                }],
                ..Default::default()
            },
        })
        .unwrap();
    s.apply(apply_request(&p)).unwrap();
    assert_eq!(s.detail(t.id).unwrap().task.tag_ids, vec![local]);
}
#[test]
fn atomic_publication_preserves_existing_destination_on_validation_failure() {
    let (tmp, _s) = fixture();
    let path = tmp.path().join("backup.cue.json");
    let (_, bytes) = serialize(Dataset::default()).unwrap();
    publish(&path, &bytes, |x| parse(x).map(|_| ())).unwrap();
    let before = fs::read(&path).unwrap();
    assert!(publish(&path, b"invalid", |x| parse(x).map(|_| ())).is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let mut d = Dataset::default();
    d.tasks
        .push(TaskDetail::capture(uuid(), "replace destination".into(), 1));
    let (_, bytes) = serialize(d).unwrap();
    publish(&path, &bytes, |x| parse(x).map(|_| ())).unwrap();
    assert_eq!(fs::read(path).unwrap(), bytes);
    assert!(!fs::read_dir(tmp.path()).unwrap().any(|e| {
        e.unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".partial")
    }));
}

#[test]
fn v1_migration_verifies_recovery_preserves_rows_and_seeds_capture_receipts() {
    let tmp = tempfile::tempdir_in(".").unwrap();
    let path = tmp.path().join("data").join("cue.sqlite3");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    crate::migrations::initialize(&conn).unwrap();
    let id = uuid();
    let time = "2020-02-29T23:59:59.123Z";
    conn.execute(
        "INSERT INTO tasks(sequence,id,title,created_at,revision) VALUES(19,?1,?2,?3,7)",
        rusqlite::params![id, "📝 e\u{301} مرحبا", time],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO tasks(sequence,id,title,created_at) VALUES(55,?1,'removed',?2)",
        rusqlite::params![uuid(), time],
    )
    .unwrap();
    conn.execute("DELETE FROM tasks WHERE sequence=55", [])
        .unwrap();
    drop(conn);
    let mut s = Storage::new(path.clone());
    let detail = s.detail(id.clone()).unwrap();
    assert_eq!(detail.task.capture_order, 19);
    assert_eq!(detail.task.revision, 7);
    assert_eq!(detail.task.updated_at, time);
    assert!(
        detail.task.notes.is_empty()
            && detail.task.subtasks.is_empty()
            && detail.task.tag_ids.is_empty()
    );
    let recoveries = fs::read_dir(tmp.path().join("backups").join("pre-migration"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect::<Vec<_>>();
    assert_eq!(recoveries.len(), 1);
    let copy = rusqlite::Connection::open(&recoveries[0]).unwrap();
    database::verify_schema(&copy, 1).unwrap();
    let title: String = copy
        .query_row("SELECT title FROM tasks WHERE sequence=19", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(title, detail.task.title);
    let create = CreateRequest {
        operation_id: id.clone(),
        request_epoch: detail.epoch,
        title,
    };
    let mut edit = detail.task.editable();
    edit.title = "edited after migration".into();
    let r = update(&mut s, &detail.task, edit);
    s.update(r).unwrap();
    assert!(s.create_v2(create.clone()).unwrap().replayed);
    drop(s);
    let mut s = Storage::new(path);
    assert!(s.create_v2(create).unwrap().replayed);
    assert_eq!(s.detail(id).unwrap().task.title, "edited after migration");
    assert_eq!(capture(&mut s, "preserved high-water").1.capture_order, 56);
    let listed = s.recoveries().unwrap().copies;
    assert_eq!(listed.len(), 1);
    let migration = &listed[0];
    assert_eq!(migration.reason, "pre_migration");
    assert_eq!(migration.outcome, "preserved");
    assert!(
        migration.operation_id.is_none()
            && migration.request_epoch.is_none()
            && migration.source_generation.is_none()
            && migration.ack.is_none()
    );
    assert_eq!(migration.counts.tasks, 1);
    let original_bytes = fs::read(&migration.path).unwrap();
    assert_eq!(migration.digest, digest(&original_bytes));
    let token = match s.select_recovery(migration.id.clone()).unwrap() {
        SelectionResult::Selected { token, counts, .. } => {
            assert_eq!(counts.tasks, 1);
            token
        }
        _ => unreachable!(),
    };
    let preview = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    assert!(preview.can_apply);
    assert_eq!(s.snapshot().unwrap().0.tasks.len(), 2);
    s.apply(apply_request(&preview)).unwrap();
    let restored = s.snapshot().unwrap().0;
    assert_eq!(restored.tasks.len(), 1);
    assert_eq!(restored.tasks[0].title, "📝 e\u{301} مرحبا");
    assert_eq!(restored.tasks[0].revision, 7);
    assert_eq!(restored.tasks[0].created_at, time);
    assert_eq!(fs::read(&migration.path).unwrap(), original_bytes);
    assert_eq!(s.recoveries().unwrap().copies.len(), 2);
}
#[test]
fn v1_backup_failure_and_schema_write_failure_preserve_exact_v1() {
    for mode in ["backup", "ddl"] {
        let tmp = tempfile::tempdir_in(".").unwrap();
        let path = tmp.path().join("data").join("cue.sqlite3");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = rusqlite::Connection::open(&path).unwrap();
        crate::migrations::initialize(&conn).unwrap();
        let id = uuid();
        conn.execute(
            "INSERT INTO tasks(id,title,created_at) VALUES(?1,'keep',?2)",
            rusqlite::params![id, timestamp()],
        )
        .unwrap();
        if mode == "backup" {
            fs::write(tmp.path().join("backups"), b"blocked").unwrap();
        } else {
            let pages: i64 = conn
                .query_row("PRAGMA page_count", [], |r| r.get(0))
                .unwrap();
            conn.execute_batch(&format!("PRAGMA max_page_count={pages}"))
                .unwrap();
        }
        let before = fs::read(&path).unwrap();
        assert!(database::initialize(&conn).is_err());
        database::verify_schema(&conn, 1).unwrap();
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row("SELECT id FROM tasks", [], |r| r.get::<_, String>(0))
                .unwrap(),
            id
        );
        assert!(conn.is_autocommit());
        drop(conn);
        assert_eq!(fs::read(&path).unwrap(), before);
    }
}
#[test]
fn taxonomy_remove_covers_trash_archive_completed_and_preserves_tasks() {
    let (_tmp, mut s) = fixture();
    let epoch = s.catalog().unwrap().epoch;
    let project = uuid();
    let tag = uuid();
    for (id, is_tag, name) in [
        (project.clone(), false, "Project"),
        (tag.clone(), true, "Tag"),
    ] {
        s.save_entity(
            SaveEntityRequest {
                operation_id: uuid(),
                request_epoch: epoch.clone(),
                id,
                name: name.into(),
                expected_revision: None,
            },
            is_tag,
        )
        .unwrap();
    }
    for i in 0..4 {
        let (_, t) = capture(&mut s, &format!("task {i}"));
        let mut edit = t.editable();
        edit.project_id = Some(project.clone());
        edit.tag_ids.push(tag.clone());
        if i == 1 {
            edit.status = Status::Done;
        }
        let r = update(&mut s, &t, edit);
        s.update(r).unwrap();
        let t = s.detail(t.id).unwrap().task;
        if i >= 2 {
            s.lifecycle(LifecycleRequest {
                operation_id: uuid(),
                request_epoch: epoch.clone(),
                id: t.id.clone(),
                expected_revision: t.revision,
                action: if i == 2 {
                    Lifecycle::Archive
                } else {
                    Lifecycle::Trash
                },
            })
            .unwrap();
        }
    }
    let c = s.catalog().unwrap();
    assert_eq!(c.projects[0].affected_tasks, 4);
    assert_eq!(c.projects[0].open_tasks, 1);
    assert_eq!(c.projects[0].completed_tasks, 1);
    let before = s.snapshot().unwrap().0;
    let rename = SaveEntityRequest {
        operation_id: uuid(),
        request_epoch: epoch.clone(),
        id: project.clone(),
        name: "renamed".into(),
        expected_revision: Some(1),
    };
    s.save_entity(rename, false).unwrap();
    assert_eq!(s.snapshot().unwrap().0.tasks, before.tasks);
    let c = s.catalog().unwrap();
    let remove = RemoveEntityRequest {
        operation_id: uuid(),
        request_epoch: epoch.clone(),
        id: project,
        expected_revision: 2,
        expected_generation: c.generation,
    };
    s.remove_entity(remove.clone(), false).unwrap();
    assert!(s.remove_entity(remove, false).unwrap().replayed);
    let after = s.snapshot().unwrap().0;
    assert_eq!(after.tasks.len(), 4);
    for (a, b) in after.tasks.iter().zip(&before.tasks) {
        assert_eq!(a.revision, b.revision + 1);
        assert!(a.project_id.is_none());
        assert_eq!(a.trashed_at, b.trashed_at);
        assert_eq!(a.archived_at, b.archived_at);
    }
    let c = s.catalog().unwrap();
    s.remove_entity(
        RemoveEntityRequest {
            operation_id: uuid(),
            request_epoch: epoch,
            id: tag,
            expected_revision: 1,
            expected_generation: c.generation,
        },
        true,
    )
    .unwrap();
    assert!(
        s.snapshot()
            .unwrap()
            .0
            .tasks
            .iter()
            .all(|t| t.tag_ids.is_empty())
    );
}
#[test]
fn checklist_reorder_and_stale_revision_do_not_partially_write() {
    let (_tmp, mut s) = fixture();
    let (_, t) = capture(&mut s, "ordered");
    let mut edit = t.editable();
    edit.subtasks = (0..3)
        .map(|i| ChecklistItem {
            id: uuid(),
            title: i.to_string(),
            completed: false,
        })
        .collect();
    let r = update(&mut s, &t, edit);
    s.update(r).unwrap();
    let t = s.detail(t.id).unwrap().task;
    let mut edit = t.editable();
    edit.subtasks.reverse();
    let r = update(&mut s, &t, edit.clone());
    s.update(r).unwrap();
    let mut stale = update(&mut s, &t, edit);
    stale.expected_revision = t.revision;
    assert_eq!(s.update(stale).unwrap_err().code, "REVISION_CONFLICT");
    let current = s.detail(t.id.clone()).unwrap().task;
    assert_eq!(
        current
            .subtasks
            .iter()
            .map(|c| c.title.as_str())
            .collect::<Vec<_>>(),
        vec!["2", "1", "0"]
    );
    let mut edit = current.editable();
    edit.subtasks.push(edit.subtasks[0].clone());
    let r = update(&mut s, &current, edit);
    assert_eq!(s.update(r).unwrap_err().code, "CHECKLIST_INVALID");
    assert_eq!(s.detail(current.id.clone()).unwrap().task, current);
}
#[test]
fn empty_replace_requires_typed_confirmation_and_retains_historical_receipts() {
    let (_tmp, mut s) = fixture();
    let (create, _) = capture(&mut s, "removed by replace");
    let token = selected(&mut s, Dataset::default());
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    assert_eq!(p.after.tasks, 0);
    let mut r = apply_request(&p);
    r.replace_confirmation = Some("replace".into());
    assert_eq!(
        s.apply(r.clone()).unwrap_err().code,
        "REPLACE_CONFIRMATION_REQUIRED"
    );
    r.replace_confirmation = Some("REPLACE".into());
    s.apply(r).unwrap();
    assert!(s.snapshot().unwrap().0.tasks.is_empty());
    assert!(s.create_v2(create).unwrap().replayed);
    let (_, new) = capture(&mut s, "new dataset");
    assert_eq!(new.capture_order, 1);
}
#[test]
fn stream_size_boundaries_and_notes_normalization_limits() {
    let (tmp, _s) = fixture();
    let (_, bytes) = serialize(Dataset::default()).unwrap();
    for size in [MAX_BYTES - 1, MAX_BYTES, MAX_BYTES + 1] {
        let mut input = bytes.clone();
        input.resize(size, b' ');
        let path = tmp.path().join(format!("size-{size}.cue.json"));
        fs::write(&path, &input).unwrap();
        if size <= MAX_BYTES {
            assert!(parse(&read_bounded(&path).unwrap()).is_ok());
        } else {
            assert_eq!(read_bounded(&path).unwrap_err().code, "BACKUP_TOO_LARGE");
        }
    }
    assert!(notes(&"📝".repeat(10000)).is_ok());
    assert_eq!(
        notes(&"📝".repeat(10001)).unwrap_err().code,
        "NOTES_TOO_LONG"
    );
    assert_eq!(notes("a\r\nb\rc\t").unwrap(), "a\nb\nc\t");
    assert!(notes("a\u{0085}b").is_err());
}
#[test]
fn m2_import_subprocess_crash_worker() {
    let Ok(path) = std::env::var("CUE_M2_CRASH_DB") else {
        return;
    };
    let source = std::env::var("CUE_M2_CRASH_BACKUP").unwrap();
    let mut s = Storage::new(path.into());
    let token = match s
        .select_bytes(
            read_bounded(Path::new(&source)).unwrap(),
            "crash fixture".into(),
        )
        .unwrap()
    {
        SelectionResult::Selected { token, .. } => token,
        _ => unreachable!(),
    };
    let p = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Replace,
            resolutions: Resolutions::default(),
        })
        .unwrap();
    let mut r = apply_request(&p);
    r.operation_id = "00000000-0000-4000-8000-000000000002".into();
    s.apply(r).unwrap();
    panic!("crash hook did not execute");
}
#[test]
fn import_process_termination_preserves_exact_old_or_new_graph_and_receipt_outcomes() {
    for phase in [
        "after_recovery",
        "during_import",
        "before_commit",
        "after_commit",
    ] {
        let (tmp, mut s) = fixture();
        capture(&mut s, "old graph");
        let before = s.snapshot().unwrap().0;
        let mut incoming = Dataset::default();
        let id = uuid();
        let time = timestamp();
        incoming.projects.push(Entity {
            id: id.clone(),
            name: "New project".into(),
            created_at: time.clone(),
            updated_at: time,
            revision: 17,
        });
        for i in 1..=2 {
            let mut t = TaskDetail::capture(uuid(), format!("new {i}"), i * 11);
            t.project_id = Some(id.clone());
            t.status = Status::Done;
            t.completed_at = Some(timestamp());
            t.subtasks.push(ChecklistItem {
                id: uuid(),
                title: "complete".into(),
                completed: true,
            });
            incoming.tasks.push(t);
        }
        incoming.canonicalize();
        let (_, bytes) = serialize(incoming.clone()).unwrap();
        let source = tmp.path().join("incoming.cue.json");
        fs::write(&source, bytes).unwrap();
        let path = s.path.clone();
        drop(s);
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "backup::tests::m2_import_subprocess_crash_worker",
            ])
            .env("CUE_M2_CRASH_DB", &path)
            .env("CUE_M2_CRASH_BACKUP", &source)
            .env("CUE_M2_CRASH_PHASE", phase)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{} {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let mut s = Storage::new(path);
        assert_eq!(
            s.snapshot().unwrap().0,
            if phase == "after_commit" {
                incoming
            } else {
                before
            }
        );
        let copies = s.recoveries().unwrap().copies;
        assert_eq!(copies.len(), 1);
        assert_eq!(
            copies[0].outcome,
            if phase == "after_commit" {
                "committed"
            } else {
                "notApplied"
            }
        );
        assert_eq!(copies[0].ack.is_some(), phase == "after_commit");
    }
}

#[test]
fn publish_classifies_io_errors_and_preserves_existing_destination_on_denied_replace() {
    assert_eq!(
        classify_io(
            &std::io::Error::new(std::io::ErrorKind::Unsupported, "no atomic replace"),
            "EXPORT_FAILED"
        )
        .code,
        "FILESYSTEM_UNSUPPORTED"
    );
    assert_eq!(
        classify_io(
            &std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied"),
            "EXPORT_FAILED"
        )
        .code,
        "FILE_ACCESS_DENIED"
    );
    assert_eq!(
        classify_io(
            &std::io::Error::new(std::io::ErrorKind::StorageFull, "full"),
            "EXPORT_FAILED"
        )
        .code,
        "DISK_FULL"
    );
    let tmp = tempfile::tempdir_in(".").unwrap();
    let dest = tmp.path().join("protected.cue.json");
    let original = b"not a valid cue backup";
    fs::write(&dest, original).unwrap();
    let orig_perms = fs::metadata(&dest).unwrap().permissions();
    let mut perms = orig_perms.clone();
    perms.set_readonly(true);
    fs::set_permissions(&dest, perms).unwrap();
    let (_, valid_bytes) = serialize(Dataset::default()).unwrap();
    let err = publish(&dest, &valid_bytes, |x| parse(x).map(|_| ())).unwrap_err();
    let _ = fs::set_permissions(&dest, orig_perms);
    assert_eq!(err.code, "FILE_ACCESS_DENIED");
    assert_eq!(fs::read(&dest).unwrap(), original);
    assert_eq!(
        fs::read_dir(tmp.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".partial"))
            .count(),
        0
    );
}

#[test]
fn existing_group_name_collision_preserves_original_identity_for_keep_local_or_rename() {
    let (_tmp, mut s) = fixture();
    let epoch = s.catalog().unwrap().epoch;
    let first = uuid();
    let second = uuid();
    for (id, name) in [(&first, "Alpha"), (&second, "Beta")] {
        s.save_entity(
            SaveEntityRequest {
                operation_id: uuid(),
                request_epoch: epoch.clone(),
                id: id.clone(),
                name: name.into(),
                expected_revision: None,
            },
            false,
        )
        .unwrap();
    }
    let mut incoming = Dataset::default();
    let now = timestamp();
    incoming.projects.push(Entity {
        id: first.clone(),
        name: "Beta".into(),
        created_at: now.clone(),
        updated_at: now,
        revision: 2,
    });
    let token = selected(&mut s, incoming);
    let collided = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: Resolutions {
                projects: vec![GroupResolution {
                    id: first.clone(),
                    choice: Choice::UseBackup,
                    target_id: None,
                    name: None,
                }],
                ..Default::default()
            },
        })
        .unwrap();
    assert!(!collided.can_apply);
    assert_eq!(collided.conflicts.len(), 1);
    assert_eq!(collided.conflicts[0].reason, "identity_name_collision");
    assert_eq!(
        collided.conflicts[0].local_id.as_deref(),
        Some(first.as_str())
    );
    assert_eq!(collided.conflicts[0].local_name.as_deref(), Some("Alpha"));
    assert_eq!(
        collided.conflicts[0]
            .local_group
            .as_ref()
            .map(|g| g.name.as_str()),
        Some("Alpha")
    );
    let reverted = s
        .preview(PreviewRequest {
            token: token.clone(),
            mode: Mode::Merge,
            resolutions: Resolutions {
                projects: vec![GroupResolution {
                    id: first.clone(),
                    choice: Choice::KeepLocal,
                    target_id: None,
                    name: None,
                }],
                ..Default::default()
            },
        })
        .unwrap();
    assert!(reverted.can_apply);
    let renamed = s
        .preview(PreviewRequest {
            token,
            mode: Mode::Merge,
            resolutions: Resolutions {
                projects: vec![GroupResolution {
                    id: first,
                    choice: Choice::Rename,
                    target_id: None,
                    name: Some("Gamma".into()),
                }],
                ..Default::default()
            },
        })
        .unwrap();
    assert!(renamed.can_apply);
}

#[test]
fn configure_verifies_delete_rollback_journal_mode() {
    let tmp = tempfile::tempdir_in(".").unwrap();
    let path = tmp.path().join("journal.sqlite3");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
    database::configure(&conn).unwrap();
    let mode: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .unwrap();
    assert!(mode.eq_ignore_ascii_case("delete"));
    let ro =
        Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    ro.execute_batch("PRAGMA journal_mode=WAL;").ok();
    drop(conn);
    drop(ro);
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
    let ro =
        Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert!(database::configure(&ro).is_err());
}
