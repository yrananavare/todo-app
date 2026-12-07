use super::*;
use crate::migrations;
use crate::task::validate_title;
use serde::Deserialize;
use tempfile::TempDir;
use uuid::Uuid;

fn fixture() -> (TempDir, Storage) {
    let temp = tempfile::tempdir_in(".").unwrap();
    let storage = Storage::new(temp.path().join("data").join("cue.sqlite3"));
    (temp, storage)
}

fn request(title: &str) -> CreateTaskRequest {
    CreateTaskRequest {
        capture_id: Uuid::new_v4().to_string(),
        title: title.into(),
    }
}

#[test]
fn shared_unicode_vectors_and_scalar_boundaries() {
    #[derive(Deserialize)]
    struct Vector {
        raw: String,
        title: Option<String>,
        code: Option<String>,
    }
    let vectors: Vec<Vector> =
        serde_json::from_str(include_str!("../../../fixtures/title-vectors.json")).unwrap();
    for vector in vectors {
        match validate_title(&vector.raw) {
            Ok(title) => assert_eq!(Some(title), vector.title),
            Err(error) => assert_eq!(Some(error.code.into()), vector.code),
        }
    }
    assert!(validate_title(&"📝".repeat(240)).is_ok());
    assert_eq!(
        validate_title(&"📝".repeat(241)).unwrap_err().code,
        "TITLE_TOO_LONG"
    );
    assert!(validate_title("a").is_ok());
}

#[test]
fn first_run_reopen_and_idempotency_preserve_exact_records() {
    let (_temp, mut store) = fixture();
    assert!(store.list().unwrap().is_empty());
    let first = request("📝 é مرحبا  <script>alert(1)</script>");
    let id = first.capture_id.clone();
    let task = store.create(first).unwrap().task;
    assert_eq!(task.revision, 1);
    let replay = store
        .create(CreateTaskRequest {
            capture_id: id.clone(),
            title: task.title.clone(),
        })
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.task, task);
    let conflict = store
        .create(CreateTaskRequest {
            capture_id: id,
            title: "different".into(),
        })
        .unwrap_err();
    assert_eq!(conflict.code, "CAPTURE_ID_CONFLICT");
    assert_eq!(conflict.write_outcome, WriteOutcome::NotCommitted);
    let second = store.create(request(&task.title)).unwrap().task;
    let path = store.path.clone();
    drop(store);
    let mut reopened = Storage::new(path);
    assert_eq!(reopened.list().unwrap(), vec![second, task]);
}

#[test]
fn invalid_titles_and_extra_request_fields_never_write() {
    let (_temp, mut store) = fixture();
    store.list().unwrap();
    for title in ["", " \u{0085}", "a\nb", "a\0b"] {
        assert!(store.create(request(title)).is_err());
    }
    assert!(store.create(request(&"x".repeat(241))).is_err());
    assert!(
        serde_json::from_str::<CreateTaskRequest>(
            r#"{"captureId":"00000000-0000-4000-8000-000000000001","title":"x","revision":99}"#
        )
        .is_err()
    );
    assert!(
        store
            .create(CreateTaskRequest {
                capture_id: "bad".into(),
                title: "x".into()
            })
            .is_err()
    );
    assert!(store.list().unwrap().is_empty());
}

#[test]
fn non_rfc_capture_ids_are_rejected_without_changing_saved_tasks() {
    let (_temp, mut store) = fixture();
    let saved = store.create(request("existing")).unwrap().task;
    for variant in ['0', '7', 'c', 'd', 'e', 'f'] {
        let error = store
            .create(CreateTaskRequest {
                capture_id: format!("00000000-0000-4000-{variant}000-000000000001"),
                title: "invalid capture".into(),
            })
            .unwrap_err();
        assert_eq!(error.code, "CAPTURE_ID_INVALID");
        assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
    }
    assert_eq!(store.list().unwrap(), vec![saved]);
}

#[test]
fn complete_list_uses_insertion_sequence_with_tied_and_backward_clocks() {
    let (_temp, mut store) = fixture();
    let mut expected = Vec::new();
    for i in 0..1001 {
        expected.push(store.create(request(&format!("Task {i}"))).unwrap().task);
    }
    let conn = store.ensure_open().unwrap();
    conn.execute(
        "UPDATE tasks SET created_at = '2026-12-05T18:00:00.000Z'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE tasks SET created_at = '2020-01-01T00:00:00.000Z' WHERE sequence > 999",
        [],
    )
    .unwrap();
    let ids: Vec<_> = store
        .list()
        .unwrap()
        .into_iter()
        .map(|task| task.id)
        .collect();
    expected.reverse();
    let expected: Vec<_> = expected.into_iter().map(|task| task.id).collect();
    assert_eq!(ids, expected);
    let path = store.path.clone();
    drop(store);
    assert_eq!(
        Storage::new(path)
            .list()
            .unwrap()
            .into_iter()
            .map(|task| task.id)
            .collect::<Vec<_>>(),
        expected
    );
}

#[test]
fn unsupported_unknown_and_corrupt_files_are_preserved() {
    for kind in ["newer", "unknown", "corrupt", "wrong-schema"] {
        let (_temp, mut store) = fixture();
        std::fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        if kind == "corrupt" {
            std::fs::write(&store.path, b"This is not SQLite").unwrap();
        } else {
            let conn = Connection::open(&store.path).unwrap();
            match kind {
                "newer" => conn
                    .execute_batch("CREATE TABLE future(x); PRAGMA user_version = 4")
                    .unwrap(),
                "unknown" => conn.execute_batch("CREATE TABLE unknown(x)").unwrap(),
                _ => conn
                    .execute_batch("CREATE TABLE tasks(id TEXT); PRAGMA user_version = 1")
                    .unwrap(),
            }
        }
        let before = std::fs::read(&store.path).unwrap();
        let error = store.list().unwrap_err();
        assert_eq!(
            error.code,
            match kind {
                "newer" => "SCHEMA_TOO_NEW",
                "corrupt" => "DATABASE_CORRUPT",
                _ => "SCHEMA_UNRECOGNIZED",
            }
        );
        assert_eq!(std::fs::read(&store.path).unwrap(), before);
        assert!(store.connection.is_none());
    }
}

#[test]
fn sqlite_lookalike_objects_are_rejected_without_modifying_the_database() {
    for version in [0, 1] {
        let (_temp, mut store) = fixture();
        std::fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        let conn = Connection::open(&store.path).unwrap();
        if version == 0 {
            conn.execute_batch(
                "CREATE TABLE sqlitex_history(value TEXT);
                 INSERT INTO sqlitex_history VALUES ('preserve me')",
            )
            .unwrap();
        } else {
            migrations::initialize(&conn).unwrap();
            conn.execute_batch(
                "CREATE TRIGGER sqlitex_rewrite AFTER INSERT ON tasks
                 BEGIN UPDATE tasks SET title = 'unexpected replacement' WHERE id = new.id; END",
            )
            .unwrap();
        }
        drop(conn);
        let before = std::fs::read(&store.path).unwrap();
        assert_eq!(store.list().unwrap_err().code, "SCHEMA_UNRECOGNIZED");
        let error = store.create(request("must not be inserted")).unwrap_err();
        assert_eq!(error.code, "SCHEMA_UNRECOGNIZED");
        assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
        assert!(store.connection.is_none());
        assert_eq!(std::fs::read(&store.path).unwrap(), before);
    }
}

#[test]
fn invalid_stored_rows_block_the_entire_snapshot() {
    for invalid_row in [
        "UPDATE tasks SET title = 'a' || char(10) || 'b'",
        "UPDATE tasks SET id = '00000000-0000-4000-0000-000000000001'",
    ] {
        let (_temp, mut store) = fixture();
        store.create(request("valid")).unwrap();
        let path = store.path.clone();
        drop(store);
        let conn = Connection::open(&path).unwrap();
        conn.execute(invalid_row, []).unwrap();
        drop(conn);
        let mut reopened = Storage::new(path);
        assert_eq!(reopened.list().unwrap_err().code, "DATABASE_INVALID_DATA");
        assert!(reopened.connection.is_none());
    }
}

#[test]
fn migration_is_atomic_when_schema_creation_fails() {
    let (_temp, store) = fixture();
    std::fs::create_dir_all(store.path.parent().unwrap()).unwrap();
    let conn = Connection::open(&store.path).unwrap();
    // Limit only this disposable database, without filling the real disk.
    conn.execute_batch("PRAGMA max_page_count = 1").unwrap();
    assert!(migrations::initialize(&conn).is_err());
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name = 'tasks'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert!(conn.is_autocommit());
}

#[test]
fn busy_lock_has_bounded_known_failure_and_safe_retry() {
    let (_temp, mut store) = fixture();
    store.list().unwrap();
    let lock = Connection::open(&store.path).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let capture = request("locked draft");
    let id = capture.capture_id.clone();
    let started = std::time::Instant::now();
    let error = store.create(capture).unwrap_err();
    assert_eq!(error.code, "DATABASE_BUSY");
    assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
    let envelope = serde_json::to_value(&error).unwrap();
    assert!(envelope["details"].get("supportedSchemaVersion").is_none());
    assert!(started.elapsed().as_secs_f64() < 5.0);
    lock.execute_batch("ROLLBACK").unwrap();
    store
        .create(CreateTaskRequest {
            capture_id: id,
            title: "locked draft".into(),
        })
        .unwrap();
    assert_eq!(store.list().unwrap().len(), 1);
}

#[test]
fn read_only_and_full_disk_failures_roll_back_without_losing_records() {
    let (_temp, mut store) = fixture();
    let saved = store.create(request("existing")).unwrap().task;
    let conn = store.ensure_open().unwrap();
    conn.execute_batch("PRAGMA query_only = ON").unwrap();
    let error = create_transaction(conn, &Uuid::new_v4().to_string(), "read only").unwrap_err();
    assert_eq!(error.code, "DATABASE_READ_ONLY");
    assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
    conn.execute_batch("PRAGMA query_only = OFF").unwrap();
    let pages: i64 = conn
        .query_row("PRAGMA page_count", [], |row| row.get(0))
        .unwrap();
    conn.execute_batch(&format!("PRAGMA max_page_count = {pages}"))
        .unwrap();
    let mut saw_full = false;
    for _ in 0..1000 {
        let result = create_transaction(conn, &Uuid::new_v4().to_string(), &"x".repeat(240));
        if let Err(error) = result {
            assert_eq!(error.code, "DISK_FULL");
            assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
            saw_full = true;
            break;
        }
    }
    assert!(saw_full);
    assert!(conn.is_autocommit());
    assert!(read_all(conn).unwrap().contains(&saved));
}

#[test]
fn lost_response_retries_the_committed_capture_once() {
    let (_temp, mut store) = fixture();
    let capture = request("lost acknowledgement");
    let id = capture.capture_id.clone();
    let committed = store.create(capture).unwrap().task;
    let path = store.path.clone();
    drop(store);
    let mut retry = Storage::new(path);
    let response = retry
        .create(CreateTaskRequest {
            capture_id: id,
            title: committed.title.clone(),
        })
        .unwrap();
    assert!(response.replayed);
    assert_eq!(response.task, committed);
    assert_eq!(retry.list().unwrap().len(), 1);
}

#[test]
fn commit_busy_is_explicitly_rolled_back() {
    let (_temp, mut store) = fixture();
    store.list().unwrap();
    let reader = Connection::open(&store.path).unwrap();
    reader.execute_batch("BEGIN; SELECT * FROM tasks").unwrap();
    let error = store.create(request("cannot commit")).unwrap_err();
    assert_eq!(error.code, "DATABASE_BUSY");
    assert_eq!(error.write_outcome, WriteOutcome::NotCommitted);
    reader.execute_batch("ROLLBACK").unwrap();
    assert!(store.list().unwrap().is_empty());
}

#[test]
fn rollback_error_preserves_specific_cause_on_unknown_commit_outcome() {
    let (_temp, mut store) = fixture();
    let conn = store.ensure_open().unwrap();
    let io_error = rollback_error(conn, AppError::new("DATABASE_UNAVAILABLE"), true);
    assert_eq!(io_error.write_outcome, WriteOutcome::Unknown);
    assert_eq!(io_error.code, "DATABASE_UNAVAILABLE");
    let generic = rollback_error(conn, AppError::new("INTERNAL_ERROR"), true);
    assert_eq!(generic.write_outcome, WriteOutcome::Unknown);
    assert_eq!(generic.code, "SAVE_UNCONFIRMED");
}

#[test]
fn subprocess_crash_worker() {
    let Ok(path) = std::env::var("CUE_CRASH_TEST_DB") else {
        return;
    };
    let mode = std::env::var("CUE_CRASH_TEST_MODE").unwrap();
    let mut store = Storage::new(path.into());
    if mode == "after" {
        store
            .create(CreateTaskRequest {
                capture_id: "00000000-0000-4000-8000-000000000001".into(),
                title: "acknowledged".into(),
            })
            .unwrap();
    } else {
        let conn = store.ensure_open().unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        conn.execute(
            "INSERT INTO tasks(id,title,created_at,updated_at,status,importance,revision,work_mode,last_progress_at) VALUES (?1,?2,?3,?3,'todo','none',1,'active',?3)",
            params![
                "00000000-0000-4000-8000-000000000001",
                "pending",
                timestamp()
            ],
        )
        .unwrap();
    }
    // Immediate process exit intentionally bypasses destructors and SQLite rollback.
    std::process::exit(0);
}

#[test]
fn process_termination_before_and_after_commit_is_atomic() {
    for mode in ["before", "after"] {
        let (_temp, mut store) = fixture();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "storage::tests::subprocess_crash_worker"])
            .env("CUE_CRASH_TEST_DB", &store.path)
            .env("CUE_CRASH_TEST_MODE", mode)
            .output()
            .unwrap();
        assert!(result.status.success());
        let tasks = store.list().unwrap();
        assert_eq!(tasks.len(), if mode == "after" { 1 } else { 0 });
        if mode == "after" {
            assert_eq!(tasks[0].title, "acknowledged");
        }
    }
}
