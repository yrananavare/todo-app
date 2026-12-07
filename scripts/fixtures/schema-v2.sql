-- Frozen M2 schema from d751337201510a30a89443952bb5d59e5baf714a.
-- Native M3 acceptance applies this only to a newly created isolated fixture.
CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80), name_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT;
CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 40), name_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)) STRICT;
CREATE TABLE tasks (sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991), id TEXT NOT NULL UNIQUE, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240), notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 10000), status TEXT NOT NULL CHECK(status IN ('todo','in_progress','done')), importance TEXT NOT NULL CHECK(importance IN ('none','low','medium','high')), due_on TEXT, project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, archived_at TEXT, trashed_at TEXT, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991), CHECK((status = 'done' AND completed_at IS NOT NULL) OR (status <> 'done' AND completed_at IS NULL))) STRICT;
CREATE TABLE task_tags (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE RESTRICT, PRIMARY KEY(task_id, tag_id)) STRICT;
CREATE TABLE subtasks (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, id TEXT NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240), completed INTEGER NOT NULL CHECK(completed IN (0,1)), PRIMARY KEY(task_id, id), UNIQUE(task_id, position)) STRICT;
CREATE TABLE dataset_meta (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), epoch TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991)) STRICT;
CREATE TABLE operation_receipts (request_epoch TEXT NOT NULL, operation_id TEXT NOT NULL, kind TEXT NOT NULL, request_hash BLOB NOT NULL CHECK(length(request_hash) = 32), result_json TEXT NOT NULL, PRIMARY KEY(request_epoch, operation_id)) STRICT;
CREATE INDEX tasks_project ON tasks(project_id, sequence);
CREATE INDEX tasks_due ON tasks(due_on, sequence);
CREATE INDEX task_tags_tag ON task_tags(tag_id, task_id);
PRAGMA user_version=2;
