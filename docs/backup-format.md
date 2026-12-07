# Cue portable backups

Cue M3 exports portable **v2** and imports **v1 or v2**. The complete
[v2 structural schema](cue-backup-v2.schema.json) and
[merge/replace design](milestone-3-design.md#17-portability) accompany the
implemented rules below. A portable format version is not a database version.

The JSON root has exactly `format`, `formatVersion`, `exportedAt`, `source`,
and `data`. `format` is `"cue.backup"`, `formatVersion` is `2`, `exportedAt`
is a UTC timestamp, and `source` contains `appVersion` and `schemaVersion`.
The latter describes the source database, not the portable format version;
current Cue exports schema version 3. That source value is informational;
it does not replace portable-format validation.

`data` has `projects`, `tags`, `tasks`, `dayPlans`, and `planningSettings`.
The first four are arrays; settings are one object. Every group contains
`id`, `name`, `createdAt`, `updatedAt`, and `revision`. Every task contains
the original M2 fields:

| Field | Contract |
|---|---|
| `id` | Lowercase RFC-variant UUID v4 |
| `captureOrder` | Unique positive safe integer; original relative capture order |
| `title` | Canonical title, 1-240 Unicode scalar values |
| `notes` | Plain text with LF newlines, at most 10,000 Unicode scalar values |
| `status` | `todo`, `in_progress`, or `done` |
| `importance` | `none`, `low`, `medium`, or `high` |
| `dueOn` | Gregorian `YYYY-MM-DD` (0001-9999), or null |
| `projectId` | A project identity in this file, or null |
| `tagIds` | Unique tag identities in this file |
| `subtasks` | Ordered `{id,title,completed}` checklist items; identities unique within parent |
| `createdAt`, `updatedAt` | UTC timestamps with exactly millisecond precision |
| `completedAt` | UTC timestamp iff Done, otherwise null; Done requires all children complete |
| `archivedAt`, `trashedAt` | UTC timestamps or null; Trash preserves archive state |
| `revision` | Positive safe integer |

V2 adds these stored task fields:

| Field | Contract |
|---|---|
| `workMode` | `active`, `waiting`, or `someday`, independent of status |
| `waitingReason` | Canonical 1-1,000-scalar plain text when waiting; otherwise null |
| `followUpOn` | Optional Gregorian date; non-null only when waiting |
| `estimateMinutes` | Null (unknown) or whole 1-1,440 minutes |
| `lastProgressAt` | UTC millisecond timestamp for meaningful progress |
| `lastReviewedAt` | UTC millisecond timestamp or null |

Waiting fields can remain historical on Done/archived/Trash tasks. Someday
cannot be In progress or have a plan reservation. `plannedOn` and
`planRevision` are IPC read projections, never extra portable task fields.

Each day plan contains `date`, `budgetMinutes` (null or whole 0-1,440),
ordered `entries: [{taskId,focus}]`, `createdAt`, `updatedAt`, and `revision`.
Dates are unique. Each task occurs at most once across every plan; all IDs
must resolve. Empty/past plans and completed/archived/Trash reservations are
included. Entry array order is meaningful; no separate position field is
exported. Task estimates are current values, not frozen timesheet entries.

Settings contain `focusTarget` (1-99), `wipLimit` (null or 1-99),
`staleAfterDays` (0-3,650), `revision`, and `updatedAt`. Factory values are
focus 3, WIP 3, stale 7; zero stale days disables stale highlighting.

Timestamps have the form `2026-12-06T12:00:00.000Z`. Integers are at most
9,007,199,254,740,991. Arrays include Completed, Archived, Trash, unused
projects/tags, and all checklist items: exports are never scoped to visible
filters. Receipts, dataset epoch/generation, local review runs/marks, transient
drafts, diagnostics and device paths are not portable content. Review
checkpoints contain no user-authored journal; portable task review/progress
timestamps remain included.
Integral JSON decimal/exponent forms such as `1.0` and `1e0` are accepted
exactly, without floating-point rounding; exports use integer tokens.

## Canonical text and strict validation

Titles/group names are Unicode `White_Space` boundary-trimmed, retain interior
text exactly, and reject C0/C1 controls and U+2028/U+2029. Project names allow
1-80 scalars; tags allow 1-40. Uniqueness within each group kind uses
`NFC(default full Unicode casefold(NFC(name)))`, not ASCII lowercase. Display
names retain user spelling. Notes preserve spaces, tabs and trailing LF;
CR/CRLF is normalized before ordinary saves, and backup notes must already
be LF-normalized. Other C0/C1 controls and malformed Unicode are invalid.
Waiting reasons use the same multiline/control rules, boundary trimming and
a separate 1,000-scalar limit. Portable reasons must already be canonical.

Import requires the complete graph, not just individually valid rows. Unknown
fields, duplicate JSON object keys, duplicate IDs/orders/name keys, dangling
links, duplicate plan dates/assignments, Someday reservations, invalid settings,
invalid dates, noncanonical text, inconsistent Done/checklist state,
and unsupported versions reject the whole file. No record is silently skipped.
Only UTF-8 is supported, optionally preceded by one BOM. Actual bytes read,
not merely file metadata, are bounded at 25 MiB; nesting depth is bounded at 32.
These rules exceed what structural JSON Schema alone can prove.

## Restore metadata

**Merge** preserves absent local records and their capture order. Missing
identities are appended in backup relative order. Semantic equality ignores
foreign `updatedAt`, `revision`, and `captureOrder`; it still compares content,
relationships, creation time and lifecycle. Different content under the same
identity requires an explicit whole-record local/backup choice. Larger
timestamps/revisions are not automatic winners. Taxonomy collisions require
explicit choices/mappings before dependent task comparisons. Applied existing
records receive local aggregate revisions/native update times; newly imported
records retain their portable metadata apart from appended local capture order.
Choosing a conflicting backup task adopts its selected content and creation
time, not its foreign revision/update time. M3 fields participate in v2
whole-task conflict comparison.

Resolve taxonomy, then tasks, then date-keyed plans/settings, then assignment
or work-mode conflicts. A missing incoming date preserves a local plan; an
explicit empty plan can conflict. Plans offer Keep local, Use backup, or an
explicitly edited vector. Plans compare budget and ordered task/focus entries,
not metadata timestamps/revisions. Existing plans retain local creation time
and receive local revision/update metadata on change; new plans retain
portable metadata.

Duplicate cross-date reservations require an explicit winning date or Unplan.
Someday/plan conflicts require explicit activation or reservation removal.
Settings differences require a singleton Keep local/Use backup choice.
No automatic union, larger-revision winner, or hidden cleanup is allowed.
Preview shows plan/assignment/settings effects and affected full-day capacities.

**Replace all** adopts the complete file graph, portable revisions/timestamps
and ordering in one logical transaction. It is not a live SQLite file swap.
It assigns a new dataset epoch while retaining local operation receipts.
It clears local review checkpoints. Typing exact `REPLACE` confirms a
particular preview, including empty backups.

## Legacy v1 compatibility

V1 contains only `projects`, `tags` and the M2 task fields above. Format
provenance is retained throughout selection/preview; absent M3 fields are not
silently treated as explicit null/reset intent.

| Operation | Exact effect |
|---|---|
| Merge, absent task identity | Import with active mode, unknown effort, no blocker/follow-up/plan/review time; progress derives from completion or creation. |
| Merge, existing task, Keep local | Preserve the complete local task. |
| Merge, existing task, Use backup | Apply supplied M2 fields, retaining local M3 fields and reservation. Invalid combinations such as incoming In progress plus local Someday require an explicit resolution. |
| Merge, plans/settings absent | Preserve every local plan and the current settings. |
| Replace | Explicitly warn, then clear plans/checkpoints, restore converted tasks/groups, reset planning defaults to 3/3/7, and use a new epoch. |

## File selection and recovery

A selected file is parsed into an immutable byte snapshot. A preview is tied
to that snapshot, mode, explicit resolutions and current dataset generation.
Any intervening change requires a fresh preview. Nothing is changed by file
selection, preview, conflict choices, or cancellation.

Every applied merge/replace first requires an atomically published, verified
full **v2** pre-import recovery JSON copy plus its manifest. Failure to create
or verify that copy blocks mutation; there is no bypass. Recovery copies contain plaintext
data and are never automatically deleted. After uncertain application or
restart, Cue checks durable operation receipts; it never automatically resumes
an import. Previewing an app-owned recovery JSON copy uses the same validation
and confirmation flow.

For a schema-v1/v2 upgrade, recovery is instead a SQLite backup-API snapshot
verified before transactional migration to schema v3. The recovery list
reports its original schema version and marks it preserved, without an import
operation or generation. Preview converts recognized old snapshots to a
bounded legacy-v1 JSON selection, preserving the format-aware Merge/Replace
rules without changing the SQLite file. The selection digest therefore differs
from the listed SQLite-byte digest. Older JSON recovery copies also retain
their actual format version and original bytes. Above-limit copies remain
available for offline rollback even when JSON preview is unavailable.
Preserve that copy and the displaced data directory before any offline
rollback. Never downgrade by editing `user_version`.
Both types live in the identity-specific app root's `backups` directory,
outside `data`: `pre-import` for JSON copies/manifests and `pre-migration`
for SQLite snapshots. An offline copy of `data` alone does not include them.

For collections beyond the portable byte limit, close Cue and preserve the
entire identity-specific data directory, including any sidecars, as described
in the README. Backups and recovery copies are not encrypted or cloud-synced.
