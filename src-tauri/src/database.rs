use crate::{
    error::{AppError, WriteOutcome},
    migrations,
    model::*,
    task::{Task, validate_id},
};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path, time::Duration};
use uuid::Uuid;

pub const TABLES: &[(&str, &str)] = &[
    (
        "projects",
        "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80), name_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT",
    ),
    (
        "tags",
        "CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 40), name_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT",
    ),
    (
        "tasks",
        "CREATE TABLE tasks (sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991), id TEXT NOT NULL UNIQUE, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240), notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 10000), status TEXT NOT NULL CHECK(status IN ('todo','in_progress','done')), importance TEXT NOT NULL CHECK(importance IN ('none','low','medium','high')), due_on TEXT, project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, archived_at TEXT, trashed_at TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), CHECK((status = 'done' AND completed_at IS NOT NULL) OR (status <> 'done' AND completed_at IS NULL))) STRICT",
    ),
    (
        "task_tags",
        "CREATE TABLE task_tags (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE RESTRICT, PRIMARY KEY(task_id, tag_id)) STRICT",
    ),
    (
        "subtasks",
        "CREATE TABLE subtasks (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, id TEXT NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240), completed INTEGER NOT NULL CHECK(completed IN (0,1)), PRIMARY KEY(task_id, id), UNIQUE(task_id, position)) STRICT",
    ),
    (
        "dataset_meta",
        "CREATE TABLE dataset_meta (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), epoch TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991)) STRICT",
    ),
    (
        "operation_receipts",
        "CREATE TABLE operation_receipts (request_epoch TEXT NOT NULL, operation_id TEXT NOT NULL, kind TEXT NOT NULL, request_hash BLOB NOT NULL CHECK(length(request_hash) = 32), result_json TEXT NOT NULL, PRIMARY KEY(request_epoch, operation_id)) STRICT",
    ),
    (
        "tasks_project",
        "CREATE INDEX tasks_project ON tasks(project_id, sequence)",
    ),
    (
        "tasks_due",
        "CREATE INDEX tasks_due ON tasks(due_on, sequence)",
    ),
    (
        "task_tags_tag",
        "CREATE INDEX task_tags_tag ON task_tags(tag_id, task_id)",
    ),
];
pub const TASKS_V3: &str = "CREATE TABLE tasks (sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991), id TEXT NOT NULL UNIQUE, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240), notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 10000), status TEXT NOT NULL CHECK(status IN ('todo','in_progress','done')), importance TEXT NOT NULL CHECK(importance IN ('none','low','medium','high')), due_on TEXT, project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, archived_at TEXT, trashed_at TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), work_mode TEXT NOT NULL CHECK(work_mode IN ('active','waiting','someday')), waiting_reason TEXT, follow_up_on TEXT, estimate_minutes INTEGER CHECK(estimate_minutes BETWEEN 1 AND 1440), last_progress_at TEXT NOT NULL, last_reviewed_at TEXT, CHECK((status = 'done' AND completed_at IS NOT NULL) OR (status <> 'done' AND completed_at IS NULL)), CHECK((work_mode = 'waiting' AND waiting_reason IS NOT NULL AND length(waiting_reason) BETWEEN 1 AND 1000) OR (work_mode <> 'waiting' AND waiting_reason IS NULL AND follow_up_on IS NULL)), CHECK(work_mode <> 'someday' OR status <> 'in_progress')) STRICT";
pub fn schema(version: i64) -> Vec<(&'static str, &'static str)> {
    if version == 1 {
        return vec![("tasks", migrations::SCHEMA)];
    }
    let mut out = TABLES.to_vec();
    if version == 3 {
        out.iter_mut().find(|(n, _)| *n == "tasks").unwrap().1 = TASKS_V3;
        out.extend_from_slice(crate::planning::TABLES);
        out.extend_from_slice(crate::review::TABLES);
    }
    out
}

pub fn fingerprint<T: serde::Serialize>(kind: &str, request: &T) -> Result<Vec<u8>, AppError> {
    let bytes = serde_json::to_vec(&("cue.operation.v1", kind, request))
        .map_err(|_| AppError::new("INTERNAL_ERROR"))?;
    Ok(Sha256::digest(bytes).to_vec())
}
pub fn configure(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;").map_err(AppError::sql)?;
    for (name, expected) in [
        ("foreign_keys", 1),
        ("synchronous", 2),
        ("busy_timeout", 3000),
    ] {
        let n: i64 = conn
            .query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))
            .map_err(AppError::sql)?;
        if n != expected {
            return Err(AppError::new("DATABASE_UNAVAILABLE"));
        }
    }
    let journal: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if !journal.eq_ignore_ascii_case("delete") {
        return Err(AppError::new("DATABASE_UNAVAILABLE"));
    }
    Ok(())
}
fn compact(s: &str) -> String {
    let mut quote = None;
    let mut out = String::new();
    for ch in s.chars() {
        if let Some(end) = quote {
            out.push(ch);
            if ch == end {
                quote = None;
            }
        } else if matches!(ch, '\'' | '"' | '`' | '[') {
            quote = Some(if ch == '[' { ']' } else { ch });
            out.push(ch);
        } else if !ch.is_whitespace() {
            out.extend(ch.to_lowercase());
        }
    }
    out
}
pub fn capture_high_water(conn: &Connection) -> Result<i64, AppError> {
    let mut stmt = conn
        .prepare("SELECT name,seq FROM sqlite_sequence")
        .map_err(AppError::sql)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(AppError::sql)?;
    let mut seq = 0;
    let mut seen = false;
    for row in rows {
        let (name, value) = row.map_err(AppError::sql)?;
        if name != "tasks" || seen || !(0..=MAX_SAFE).contains(&value) {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
        seq = value;
        seen = true;
    }
    let maximum: i64 = conn
        .query_row("SELECT coalesce(max(sequence),0) FROM tasks", [], |r| {
            r.get(0)
        })
        .map_err(AppError::sql)?;
    if seq < maximum {
        return Err(AppError::new("DATABASE_INVALID_DATA"));
    }
    Ok(seq)
}
pub fn verify_schema(conn: &Connection, version: i64) -> Result<(), AppError> {
    let mut stmt = conn
        .prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name")
        .map_err(AppError::sql)?;
    let found: BTreeMap<String, String> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(AppError::sql)?
        .collect::<Result<_, _>>()
        .map_err(AppError::sql)?;
    let expected: BTreeMap<String, String> = schema(version)
        .iter()
        .map(|(n, s)| (n.to_string(), compact(s)))
        .collect();
    if found
        .into_iter()
        .map(|(n, s)| (n, compact(&s)))
        .collect::<BTreeMap<_, _>>()
        != expected
    {
        return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
    }
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if integrity != "ok" {
        return Err(AppError::new("DATABASE_CORRUPT"));
    }
    let bad: Option<String> = conn
        .query_row("PRAGMA foreign_key_check", [], |r| r.get(0))
        .optional()
        .map_err(AppError::sql)?;
    if bad.is_some() {
        return Err(AppError::new("DATABASE_INVALID_DATA"));
    }
    Ok(())
}
fn create_schema(conn: &Connection) -> Result<(), AppError> {
    for (_, sql) in schema(3) {
        conn.execute_batch(sql).map_err(AppError::sql)?;
    }
    conn.execute(
        "INSERT INTO dataset_meta VALUES(1,?1,1)",
        [Uuid::new_v4().to_string()],
    )
    .map_err(AppError::sql)?;
    conn.execute(
        "INSERT INTO planning_settings VALUES(1,3,3,7,1,?1)",
        [crate::task::timestamp()],
    )
    .map_err(AppError::sql)?;
    Ok(())
}
fn old_tasks(conn: &Connection) -> Result<Vec<(i64, Task)>, AppError> {
    let mut stmt = conn
        .prepare("SELECT sequence,id,title,created_at,revision FROM tasks ORDER BY sequence")
        .map_err(AppError::sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                Task {
                    id: r.get(1)?,
                    title: r.get(2)?,
                    created_at: r.get(3)?,
                    revision: r.get(4)?,
                },
            ))
        })
        .map_err(AppError::sql)?;
    let mut out = Vec::new();
    for row in rows {
        let (order, t) = row.map_err(AppError::sql)?;
        t.validate()?;
        if !(1..=MAX_SAFE).contains(&order) {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
        out.push((order, t));
    }
    Ok(out)
}
pub(crate) fn read_v1_recovery(path: &Path) -> Result<Dataset, AppError> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(AppError::sql)?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if ![1, 2, 3].contains(&version) {
        return Err(AppError::new("RECOVERY_COPY_FAILED"));
    }
    verify_schema(&conn, version)?;
    capture_high_water(&conn)?;
    if version != 1 {
        validate_control(&conn)?;
        return read_dataset_version(&conn, version);
    }
    let mut data = Dataset::default();
    for (order, old) in old_tasks(&conn)? {
        let mut t = TaskDetail::capture(old.id, old.title, order);
        t.created_at = old.created_at.clone();
        t.updated_at = old.created_at;
        t.last_progress_at = t.created_at.clone();
        t.revision = old.revision;
        data.tasks.push(t);
    }
    data.validate()?;
    Ok(data)
}
pub fn initialize(conn: &Connection) -> Result<(), AppError> {
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if v > 3 {
        let mut e = AppError::new("SCHEMA_TOO_NEW");
        e.details = Some(Box::new(crate::error::Details {
            database_path: None,
            found_schema_version: Some(v),
            supported_schema_version: Some(3),
        }));
        return Err(e);
    }
    if v == 3 {
        verify_schema(conn, 3)?;
        configure(conn)?;
        read_dataset(conn)?;
        validate_control(conn)?;
        return Ok(());
    }
    if v == 2 {
        return migrate_v2(conn);
    }
    if v != 0 && v != 1 {
        return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
    }
    let (original, high_water) = if v == 1 {
        verify_schema(conn, 1)?;
        let rows = old_tasks(conn)?;
        let high_water = capture_high_water(conn)?;
        let path = conn
            .path()
            .ok_or_else(|| AppError::new("MIGRATION_FAILED"))?;
        let recovery = crate::storage::recovery_root(Path::new(path))?
            .join("backups")
            .join("pre-migration")
            .join(format!("{}.sqlite3", Uuid::new_v4()));
        std::fs::create_dir_all(recovery.parent().unwrap())
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        let partial = recovery.with_extension("partial");
        let copied = (|| {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&partial)
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            let mut dest = Connection::open(&partial).map_err(AppError::sql)?;
            let backup = rusqlite::backup::Backup::new(conn, &mut dest).map_err(AppError::sql)?;
            let mut blocked = None;
            loop {
                match backup.step(100).map_err(AppError::sql)? {
                    rusqlite::backup::StepResult::Done => break,
                    rusqlite::backup::StepResult::More => blocked = None,
                    rusqlite::backup::StepResult::Busy | rusqlite::backup::StepResult::Locked => {
                        let start = blocked.get_or_insert_with(std::time::Instant::now);
                        if start.elapsed() >= Duration::from_millis(3000) {
                            return Err(AppError::new("DATABASE_BUSY"));
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    _ => return Err(AppError::new("RECOVERY_COPY_FAILED")),
                }
            }
            drop(backup);
            verify_schema(&dest, 1)?;
            if old_tasks(&dest)? != rows || capture_high_water(&dest)? != high_water {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            drop(dest);
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&partial)
                .and_then(|f| f.sync_all())
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            let copied_digest = file_digest(&partial)?;
            crate::backup::atomic_replace(&partial, &recovery)
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            let dest =
                Connection::open_with_flags(&recovery, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                    .map_err(AppError::sql)?;
            verify_schema(&dest, 1)?;
            if old_tasks(&dest)? != rows || capture_high_water(&dest)? != high_water {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            if file_digest(&recovery)? != copied_digest {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            drop(dest);
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&recovery)
                .and_then(|f| f.sync_all())
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            Ok(())
        })();
        if partial.exists() {
            let _ = std::fs::remove_file(&partial);
        }
        copied?;
        (rows, high_water)
    } else {
        let n: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::sql)?;
        if n != 0 {
            return Err(AppError::new("SCHEMA_UNRECOGNIZED"));
        }
        (Vec::new(), 0)
    };
    configure(conn)?;
    transaction(conn, || {
        if v == 1 && (old_tasks(conn)? != original || capture_high_water(conn)? != high_water) {
            return Err(AppError::new("MIGRATION_FAILED"));
        }
        if v == 1 {
            conn.execute_batch("DROP TABLE tasks")
                .map_err(AppError::sql)?;
        }
        create_schema(conn)?;
        let (epoch, _) = meta(conn)?;
        let mut data = Dataset::default();
        data.planning_settings.updated_at = crate::task::timestamp();
        for (order, old) in &original {
            let mut t = TaskDetail::capture(old.id.clone(), old.title.clone(), *order);
            t.created_at = old.created_at.clone();
            t.updated_at = old.created_at.clone();
            t.last_progress_at = old.created_at.clone();
            t.revision = old.revision;
            data.tasks.push(t);
        }
        write_diff(conn, &Dataset::default(), &data)?;
        if high_water > 0 {
            conn.execute("DELETE FROM sqlite_sequence WHERE name='tasks'", [])
                .map_err(AppError::sql)?;
            conn.execute(
                "INSERT INTO sqlite_sequence(name,seq) VALUES('tasks',?1)",
                [high_water],
            )
            .map_err(AppError::sql)?;
        }
        for (_, t) in &original {
            let req = CreateRequest {
                operation_id: t.id.clone(),
                request_epoch: epoch.clone(),
                title: t.title.clone(),
            };
            let ack = MutationAck {
                operation_id: t.id.clone(),
                request_epoch: epoch.clone(),
                result_epoch: epoch.clone(),
                committed_generation: 1,
                replayed: false,
                effect: Effect::Task {
                    task_id: t.id.clone(),
                    revision: t.revision,
                    changed: true,
                },
                recovery_copy_id: None,
            };
            insert_receipt(
                conn,
                "create_task",
                &epoch,
                &t.id,
                &fingerprint("create_task", &req)?,
                &ack,
            )?;
        }
        conn.execute_batch("PRAGMA user_version=3")
            .map_err(AppError::sql)?;
        verify_schema(conn, 3)?;
        validate_control(conn)?;
        read_dataset(conn)?;
        Ok(())
    })?;
    Ok(())
}
type RawReceipt = (String, String, String, Vec<u8>, String);
fn raw_controls(conn: &Connection) -> Result<Vec<RawReceipt>, AppError> {
    let mut s=conn.prepare("SELECT request_epoch,operation_id,kind,request_hash,result_json FROM operation_receipts ORDER BY request_epoch,operation_id").map_err(AppError::sql)?;
    s.query_map([], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
    })
    .map_err(AppError::sql)?
    .collect::<Result<_, _>>()
    .map_err(AppError::sql)
}
fn migrate_v2(conn: &Connection) -> Result<(), AppError> {
    verify_schema(conn, 2)?;
    validate_control(conn)?;
    let original = read_dataset_version(conn, 2)?;
    let control = raw_controls(conn)?;
    let identity = meta(conn)?;
    let high_water = capture_high_water(conn)?;
    let root = crate::storage::recovery_root(Path::new(
        conn.path()
            .ok_or_else(|| AppError::new("MIGRATION_FAILED"))?,
    ))?
    .join("backups")
    .join("pre-migration");
    std::fs::create_dir_all(&root).map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
    let path = root.join(format!("{}.sqlite3", Uuid::new_v4()));
    let partial = path.with_extension("partial");
    let matches = |c: &Connection| -> Result<(), AppError> {
        verify_schema(c, 2)?;
        validate_control(c)?;
        if read_dataset_version(c, 2)? != original
            || raw_controls(c)? != control
            || meta(c)? != identity
            || capture_high_water(c)? != high_water
        {
            return Err(AppError::new("RECOVERY_COPY_FAILED"));
        }
        Ok(())
    };
    let preserved = (|| {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        let mut dest = Connection::open(&partial).map_err(AppError::sql)?;
        let b = rusqlite::backup::Backup::new(conn, &mut dest).map_err(AppError::sql)?;
        let mut blocked = None;
        loop {
            match b.step(100).map_err(AppError::sql)? {
                rusqlite::backup::StepResult::Done => break,
                rusqlite::backup::StepResult::More => blocked = None,
                rusqlite::backup::StepResult::Busy | rusqlite::backup::StepResult::Locked => {
                    if blocked
                        .get_or_insert_with(std::time::Instant::now)
                        .elapsed()
                        >= Duration::from_millis(3000)
                    {
                        return Err(AppError::new("DATABASE_BUSY"));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                _ => return Err(AppError::new("RECOVERY_COPY_FAILED")),
            }
        }
        drop(b);
        matches(&dest)?;
        drop(dest);
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&partial)
            .and_then(|f| f.sync_all())
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        let hash = file_digest(&partial)?;
        crate::backup::atomic_replace(&partial, &path)
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        let dest = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(AppError::sql)?;
        matches(&dest)?;
        drop(dest);
        if hash != file_digest(&path)? {
            return Err(AppError::new("RECOVERY_COPY_FAILED"));
        }
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .and_then(|f| f.sync_all())
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        Ok(())
    })();
    if partial.exists() {
        let _ = std::fs::remove_file(&partial);
    }
    preserved?;
    #[cfg(test)]
    crate::m3_tests::crash_at("after_migration_backup");
    configure(conn)?;
    transaction(conn, || {
        matches(conn).map_err(|_| AppError::new("MIGRATION_FAILED"))?;
        conn.execute_batch("DROP TABLE task_tags; DROP TABLE subtasks; DROP TABLE tasks;")
            .map_err(AppError::sql)?;
        #[cfg(test)]
        crate::m3_tests::crash_at("during_migration_rebuild");
        for (name, sql) in schema(3) {
            if [
                "tasks",
                "task_tags",
                "subtasks",
                "tasks_project",
                "tasks_due",
                "task_tags_tag",
            ]
            .contains(&name)
                || crate::planning::TABLES
                    .iter()
                    .chain(crate::review::TABLES)
                    .any(|(n, _)| *n == name)
            {
                conn.execute_batch(sql).map_err(AppError::sql)?;
            }
        }
        let mut after = original.clone();
        after.planning_settings.updated_at = crate::task::timestamp();
        let before = Dataset {
            projects: original.projects.clone(),
            tags: original.tags.clone(),
            ..Dataset::default()
        };
        write_diff(conn, &before, &after)?;
        conn.execute("DELETE FROM sqlite_sequence WHERE name='tasks'", [])
            .map_err(AppError::sql)?;
        conn.execute(
            "INSERT INTO sqlite_sequence(name,seq) VALUES('tasks',?1)",
            [high_water],
        )
        .map_err(AppError::sql)?;
        conn.execute_batch("PRAGMA user_version=3")
            .map_err(AppError::sql)?;
        verify_schema(conn, 3)?;
        validate_control(conn)?;
        if read_dataset(conn)? != after
            || raw_controls(conn)? != control
            || meta(conn)? != identity
            || capture_high_water(conn)? != high_water
        {
            return Err(AppError::new("MIGRATION_FAILED"));
        }
        #[cfg(test)]
        crate::m3_tests::crash_at("before_migration_commit");
        Ok(())
    })?;
    verify_schema(conn, 3)?;
    read_dataset(conn)?;
    Ok(())
}
fn file_digest(path: &Path) -> Result<Vec<u8>, AppError> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 8192];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(hash.finalize().to_vec())
}
pub fn meta(conn: &Connection) -> Result<(String, i64), AppError> {
    let (epoch, generation): (String, i64) = conn
        .query_row(
            "SELECT epoch,generation FROM dataset_meta WHERE singleton=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(AppError::sql)?;
    validate_id(&epoch)?;
    if !(1..=MAX_SAFE).contains(&generation) {
        return Err(AppError::new("DATABASE_INVALID_DATA"));
    }
    Ok((epoch, generation))
}
/// SQLite's per-connection change counter: it differs whenever another connection committed in the interim and
/// is unchanged by this connection's own commits.
pub fn data_version(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(AppError::sql)
}
fn validate_control(conn: &Connection) -> Result<(), AppError> {
    meta(conn)?;
    capture_high_water(conn)?;
    let n: i64 = conn
        .query_row("SELECT count(*) FROM dataset_meta", [], |r| r.get(0))
        .map_err(AppError::sql)?;
    if n != 1 {
        return Err(AppError::new("DATABASE_INVALID_DATA"));
    }
    let mut stmt=conn.prepare("SELECT request_epoch,operation_id,kind,request_hash,result_json FROM operation_receipts").map_err(AppError::sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Vec<u8>>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(AppError::sql)?;
    for row in rows {
        let (epoch, id, kind, hash, json) = row.map_err(AppError::sql)?;
        let ack: MutationAck =
            serde_json::from_str(&json).map_err(|_| AppError::new("DATABASE_INVALID_DATA"))?;
        validate_ack(&kind, &epoch, &id, &hash, &ack)?;
    }
    Ok(())
}
pub fn read_dataset(conn: &Connection) -> Result<Dataset, AppError> {
    read_dataset_version(conn, 3)
}
fn read_dataset_version(conn: &Connection, version: i64) -> Result<Dataset, AppError> {
    let entities = |table: &str| -> Result<Vec<Entity>, AppError> {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id,name,created_at,updated_at,revision,name_key FROM {table}"
            ))
            .map_err(AppError::sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    Entity {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        created_at: r.get(2)?,
                        updated_at: r.get(3)?,
                        revision: r.get(4)?,
                    },
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(AppError::sql)?;
        let mut out = Vec::new();
        for row in rows {
            let (e, key) = row.map_err(AppError::sql)?;
            if name_key(&e.name) != key {
                return Err(AppError::new("DATABASE_INVALID_DATA"));
            }
            out.push(e);
        }
        Ok(out)
    };
    let mut data = Dataset {
        projects: entities("projects")?,
        tags: entities("tags")?,
        tasks: vec![],
        ..Dataset::default()
    };
    let extension = if version == 3 {
        "work_mode,waiting_reason,follow_up_on,estimate_minutes,last_progress_at,last_reviewed_at"
    } else {
        "'active',NULL,NULL,NULL,coalesce(completed_at,created_at),NULL"
    };
    let sql = format!(
        "SELECT id,sequence,title,notes,status,importance,due_on,project_id,created_at,updated_at,completed_at,archived_at,trashed_at,revision,{extension} FROM tasks ORDER BY sequence"
    );
    let mut stmt = conn.prepare(&sql).map_err(AppError::sql)?;
    let rows = stmt
        .query_map([], |r| {
            let status: String = r.get(4)?;
            let importance: String = r.get(5)?;
            Ok((
                TaskDetail {
                    id: r.get(0)?,
                    capture_order: r.get(1)?,
                    title: r.get(2)?,
                    notes: r.get(3)?,
                    status: Status::Todo,
                    importance: Importance::None,
                    due_on: r.get(6)?,
                    project_id: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                    completed_at: r.get(10)?,
                    archived_at: r.get(11)?,
                    trashed_at: r.get(12)?,
                    revision: r.get(13)?,
                    tag_ids: vec![],
                    subtasks: vec![],
                    work_mode: match r.get::<_, String>(14)?.as_str() {
                        "active" => WorkMode::Active,
                        "waiting" => WorkMode::Waiting,
                        "someday" => WorkMode::Someday,
                        _ => return Err(rusqlite::Error::InvalidQuery),
                    },
                    waiting_reason: r.get(15)?,
                    follow_up_on: r.get(16)?,
                    estimate_minutes: r.get(17)?,
                    last_progress_at: r.get(18)?,
                    last_reviewed_at: r.get(19)?,
                },
                status,
                importance,
            ))
        })
        .map_err(AppError::sql)?;
    for row in rows {
        let (mut t, status, importance) = row.map_err(AppError::sql)?;
        t.status = match status.as_str() {
            "todo" => Status::Todo,
            "in_progress" => Status::InProgress,
            "done" => Status::Done,
            _ => return Err(AppError::new("DATABASE_INVALID_DATA")),
        };
        t.importance = match importance.as_str() {
            "none" => Importance::None,
            "low" => Importance::Low,
            "medium" => Importance::Medium,
            "high" => Importance::High,
            _ => return Err(AppError::new("DATABASE_INVALID_DATA")),
        };
        data.tasks.push(t);
    }
    let indices: BTreeMap<_, _> = data
        .tasks
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.clone(), i))
        .collect();
    let mut stmt = conn
        .prepare("SELECT task_id,tag_id FROM task_tags ORDER BY tag_id")
        .map_err(AppError::sql)?;
    for row in stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(AppError::sql)?
    {
        let (id, tag) = row.map_err(AppError::sql)?;
        let i = indices
            .get(&id)
            .ok_or_else(|| AppError::new("DATABASE_INVALID_DATA"))?;
        data.tasks[*i].tag_ids.push(tag);
    }
    let mut stmt = conn
        .prepare(
            "SELECT task_id,id,position,title,completed FROM subtasks ORDER BY task_id,position",
        )
        .map_err(AppError::sql)?;
    for row in stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(AppError::sql)?
    {
        let (task, id, pos, title, completed) = row.map_err(AppError::sql)?;
        let i = indices
            .get(&task)
            .ok_or_else(|| AppError::new("DATABASE_INVALID_DATA"))?;
        let children = &mut data.tasks[*i].subtasks;
        if pos != children.len() as i64 || ![0, 1].contains(&completed) {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
        children.push(ChecklistItem {
            id,
            title,
            completed: completed == 1,
        });
    }
    if version == 3 {
        crate::planning::read(conn, &mut data)?;
        crate::review::read(conn, &mut data)?;
        let (epoch, _) = meta(conn)?;
        if data.reviews.runs.iter().any(|r| r.request_epoch != epoch) {
            return Err(AppError::new("DATABASE_INVALID_DATA"));
        }
    }
    data.validate()
        .map_err(|_| AppError::new("DATABASE_INVALID_DATA"))?;
    Ok(data)
}
pub fn write_diff(conn: &Connection, before: &Dataset, after: &Dataset) -> Result<(), AppError> {
    crate::planning::clear_changed_entries(conn, before, after)?;
    // Tasks normally keep their position across a change, so only the positions that differ need id lookups.
    let common = before.tasks.len().min(after.tasks.len());
    let differs = |i: usize| before.tasks[i] != after.tasks[i];
    let changed_before: Vec<&TaskDetail> = (0..common)
        .filter(|&i| differs(i))
        .map(|i| &before.tasks[i])
        .chain(&before.tasks[common..])
        .collect();
    let changed_after: Vec<&TaskDetail> = (0..common)
        .filter(|&i| differs(i))
        .map(|i| &after.tasks[i])
        .chain(&after.tasks[common..])
        .collect();
    let tasks: BTreeMap<_, _> = changed_after.iter().map(|t| (&t.id, *t)).collect();
    for &old in &changed_before {
        if tasks.get(&old.id).is_none_or(|t| *t != old) {
            conn.execute("DELETE FROM task_tags WHERE task_id=?1", [&old.id])
                .map_err(AppError::sql)?;
            conn.execute("DELETE FROM subtasks WHERE task_id=?1", [&old.id])
                .map_err(AppError::sql)?;
            if !tasks.contains_key(&old.id) {
                conn.execute("DELETE FROM tasks WHERE id=?1", [&old.id])
                    .map_err(AppError::sql)?;
            }
        }
    }
    // Clear affected references before removing taxonomy, including references in Trash.
    for old in &before.projects {
        if !after.projects.iter().any(|e| e.id == old.id) {
            conn.execute(
                "UPDATE tasks SET project_id=NULL WHERE project_id=?1",
                [&old.id],
            )
            .map_err(AppError::sql)?;
        }
    }
    for old in &before.tags {
        if !after.tags.iter().any(|e| e.id == old.id) {
            conn.execute("DELETE FROM task_tags WHERE tag_id=?1", [&old.id])
                .map_err(AppError::sql)?;
        }
    }
    for (table, old, new) in [
        ("projects", &before.projects, &after.projects),
        ("tags", &before.tags, &after.tags),
    ] {
        for e in old {
            if !new.iter().any(|n| n.id == e.id) {
                conn.execute(&format!("DELETE FROM {table} WHERE id=?1"), [&e.id])
                    .map_err(AppError::sql)?;
            }
        }
        // Free unique names inside the transaction before a reviewed name swap.
        for e in old {
            if new.iter().any(|n| n.id == e.id && n.name != e.name) {
                conn.execute(
                    &format!("UPDATE {table} SET name_key=?2 WHERE id=?1"),
                    params![e.id, format!("pending:{}", e.id)],
                )
                .map_err(AppError::sql)?;
            }
        }
        for e in new {
            if old.iter().any(|o| o == e) {
                continue;
            }
            conn.execute(&format!("INSERT INTO {table}(id,name,name_key,created_at,updated_at,revision) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,created_at=excluded.created_at,updated_at=excluded.updated_at,revision=excluded.revision"),
                params![e.id,e.name,name_key(&e.name),e.created_at,e.updated_at,e.revision]).map_err(AppError::sql)?;
        }
    }
    let old: BTreeMap<_, _> = changed_before.iter().map(|t| (&t.id, *t)).collect();
    for &t in &changed_after {
        if old.get(&t.id).is_some_and(|v| *v == t) {
            continue;
        }
        let status = match t.status {
            Status::Todo => "todo",
            Status::InProgress => "in_progress",
            Status::Done => "done",
        };
        let importance = match t.importance {
            Importance::None => "none",
            Importance::Low => "low",
            Importance::Medium => "medium",
            Importance::High => "high",
        };
        let mode = match t.work_mode {
            WorkMode::Active => "active",
            WorkMode::Waiting => "waiting",
            WorkMode::Someday => "someday",
        };
        conn.execute("INSERT INTO tasks(sequence,id,title,notes,status,importance,due_on,project_id,created_at,updated_at,completed_at,archived_at,trashed_at,revision,work_mode,waiting_reason,follow_up_on,estimate_minutes,last_progress_at,last_reviewed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20) ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence,title=excluded.title,notes=excluded.notes,status=excluded.status,importance=excluded.importance,due_on=excluded.due_on,project_id=excluded.project_id,created_at=excluded.created_at,updated_at=excluded.updated_at,completed_at=excluded.completed_at,archived_at=excluded.archived_at,trashed_at=excluded.trashed_at,revision=excluded.revision,work_mode=excluded.work_mode,waiting_reason=excluded.waiting_reason,follow_up_on=excluded.follow_up_on,estimate_minutes=excluded.estimate_minutes,last_progress_at=excluded.last_progress_at,last_reviewed_at=excluded.last_reviewed_at",
            params![t.capture_order,t.id,t.title,t.notes,status,importance,t.due_on,t.project_id,t.created_at,t.updated_at,t.completed_at,t.archived_at,t.trashed_at,t.revision,mode,t.waiting_reason,t.follow_up_on,t.estimate_minutes,t.last_progress_at,t.last_reviewed_at]).map_err(AppError::sql)?;
        for id in &t.tag_ids {
            conn.execute("INSERT INTO task_tags VALUES(?1,?2)", params![t.id, id])
                .map_err(AppError::sql)?;
        }
        for (pos, s) in t.subtasks.iter().enumerate() {
            conn.execute(
                "INSERT INTO subtasks VALUES(?1,?2,?3,?4,?5)",
                params![t.id, s.id, pos as i64, s.title, s.completed],
            )
            .map_err(AppError::sql)?;
        }
    }
    crate::planning::write(conn, before, after)?;
    crate::review::write(conn, before, after)?;
    Ok(())
}
pub fn receipt(
    conn: &Connection,
    epoch: &str,
    id: &str,
) -> Result<Option<(Vec<u8>, MutationAck)>, AppError> {
    let row:Option<(String,Vec<u8>,String)>=conn.query_row("SELECT kind,request_hash,result_json FROM operation_receipts WHERE request_epoch=?1 AND operation_id=?2",params![epoch,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(AppError::sql)?;
    row.map(|(kind, hash, json)| {
        let ack =
            serde_json::from_str(&json).map_err(|_| AppError::new("DATABASE_INVALID_DATA"))?;
        validate_ack(&kind, epoch, id, &hash, &ack)?;
        Ok((hash, ack))
    })
    .transpose()
}
pub fn insert_receipt(
    conn: &Connection,
    kind: &str,
    epoch: &str,
    id: &str,
    hash: &[u8],
    ack: &MutationAck,
) -> Result<(), AppError> {
    validate_ack(kind, epoch, id, hash, ack)?;
    conn.execute(
        "INSERT INTO operation_receipts VALUES(?1,?2,?3,?4,?5)",
        params![
            epoch,
            id,
            kind,
            hash,
            serde_json::to_string(ack).map_err(|_| AppError::new("INTERNAL_ERROR"))?
        ],
    )
    .map_err(AppError::sql)?;
    Ok(())
}

fn validate_ack(
    kind: &str,
    epoch: &str,
    id: &str,
    hash: &[u8],
    ack: &MutationAck,
) -> Result<(), AppError> {
    let invalid = || AppError::new("DATABASE_INVALID_DATA");
    validate_id(epoch).map_err(|_| invalid())?;
    validate_id(id).map_err(|_| invalid())?;
    validate_id(&ack.result_epoch).map_err(|_| invalid())?;
    if hash.len() != 32
        || ack.request_epoch != epoch
        || ack.operation_id != id
        || ack.replayed
        || !(1..=MAX_SAFE).contains(&ack.committed_generation)
    {
        return Err(invalid());
    }
    let valid_count = |n: usize| n as u128 <= MAX_SAFE as u128;
    let valid_group =
        |g: &GroupChanges| valid_count(g.added) && valid_count(g.updated) && valid_count(g.removed);
    let matches = match &ack.effect {
        Effect::Task {
            task_id, revision, ..
        } => {
            validate_id(task_id).map_err(|_| invalid())?;
            matches!(
                kind,
                "create_task"
                    | "update_task"
                    | "set_task_status"
                    | "set_task_lifecycle"
                    | "mark_task_progress"
            ) && (kind != "create_task" || task_id == id)
                && (1..=MAX_SAFE).contains(revision)
        }
        Effect::Project { id, affected_tasks } => {
            validate_id(id).is_ok()
                && matches!(kind, "save_project" | "remove_project")
                && valid_count(*affected_tasks)
        }
        Effect::Tag { id, affected_tasks } => {
            validate_id(id).is_ok()
                && matches!(kind, "save_tag" | "remove_tag")
                && valid_count(*affected_tasks)
        }
        Effect::Plan {
            plans,
            activated_tasks,
            ..
        } => {
            kind == "save_day_plan"
                && plans
                    .iter()
                    .all(|p| valid_date(&p.date) && (1..=MAX_SAFE).contains(&p.revision))
                && activated_tasks
                    .iter()
                    .all(|t| validate_id(&t.id).is_ok() && (1..=MAX_SAFE).contains(&t.revision))
        }
        Effect::TaskPlan {
            task_id,
            revision,
            plans,
            ..
        } => {
            matches!(kind, "set_task_work_mode" | "update_task")
                && validate_id(task_id).is_ok()
                && (1..=MAX_SAFE).contains(revision)
                && plans
                    .iter()
                    .all(|p| valid_date(&p.date) && (1..=MAX_SAFE).contains(&p.revision))
        }
        Effect::Settings { revision, .. } => {
            kind == "save_planning_settings" && (1..=MAX_SAFE).contains(revision)
        }
        Effect::Review {
            run_id,
            revision,
            remaining_entities,
            ..
        } => {
            matches!(
                kind,
                "start_review" | "advance_review" | "finish_review" | "apply_review_action"
            ) && validate_id(run_id).is_ok()
                && (1..=MAX_SAFE).contains(revision)
                && valid_count(*remaining_entities)
        }
        Effect::Import {
            added,
            updated,
            unchanged,
            kept_local,
            removed,
            group_changes,
        } => {
            kind == "apply_import"
                && [*added, *updated, *unchanged, *kept_local, *removed]
                    .into_iter()
                    .all(valid_count)
                && valid_group(&group_changes.projects)
                && valid_group(&group_changes.tags)
        }
    };
    if !matches
        || if kind == "apply_import" {
            ack.recovery_copy_id.as_deref() != Some(id)
        } else {
            ack.recovery_copy_id.is_some() || ack.result_epoch != epoch
        }
    {
        return Err(invalid());
    }
    Ok(())
}
pub fn transaction<T>(
    conn: &Connection,
    op: impl FnOnce() -> Result<T, AppError>,
) -> Result<T, AppError> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(AppError::sql)?;
    match op() {
        Ok(value) => match conn.execute_batch("COMMIT") {
            Ok(()) => Ok(value),
            Err(e) => Err(rollback(conn, AppError::sql(e), true)),
        },
        Err(e) => Err(rollback(conn, e, false)),
    }
}
pub fn rollback(conn: &Connection, mut e: AppError, commit: bool) -> AppError {
    e.write_outcome = if conn.is_autocommit() {
        if commit {
            WriteOutcome::Unknown
        } else {
            WriteOutcome::NotCommitted
        }
    } else if conn.execute_batch("ROLLBACK").is_ok() && conn.is_autocommit() {
        WriteOutcome::NotCommitted
    } else {
        WriteOutcome::Unknown
    };
    e
}
