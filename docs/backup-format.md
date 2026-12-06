# Cue portable backup v1

The JSON root has exactly `format`, `formatVersion`, `exportedAt`, `source`,
and `data`. `format` is `"cue.backup"`, `formatVersion` is `1`, `exportedAt`
is a UTC timestamp, and `source` contains `appVersion` and `schemaVersion`.
The latter describes the source database, not the portable format version;
current Cue exports schema version 2.

`data` has three arrays: `projects`, `tags`, and `tasks`. Every group contains
`id`, `name`, `createdAt`, `updatedAt`, and `revision`. Every task contains:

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

Timestamps have the form `2026-12-06T12:00:00.000Z`. Integers are at most
9,007,199,254,740,991. Arrays include Completed, Archived, Trash, unused
projects/tags, and all checklist items: exports are never scoped to visible
filters. Receipts, dataset epoch/generation, local diagnostics, and device
paths are not portable content.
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

Import requires the complete graph, not just individually valid rows. Unknown
fields, duplicate JSON object keys, duplicate IDs/orders/name keys, dangling
links, invalid dates, noncanonical text, inconsistent Done/checklist state,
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
records retain their portable metadata.

**Replace all** adopts the complete file graph, portable revisions/timestamps
and ordering in one logical transaction. It is not a live SQLite file swap.
It assigns a new dataset epoch while retaining local operation receipts.
Typing exact `REPLACE` confirms a particular preview, including empty backups.

A selected file is parsed into an immutable byte snapshot. A preview is tied
to that snapshot, mode, explicit resolutions and current dataset generation.
Any intervening change requires a fresh preview. Nothing is changed by file
selection, preview, conflict choices, or cancellation.

Every applied merge/replace first requires an atomically published, verified
pre-import recovery JSON copy plus its manifest. Failure to create/verify that
copy blocks mutation; there is no bypass. Recovery copies contain plaintext
data and are never automatically deleted. After uncertain application or
restart, Cue checks durable operation receipts; it never automatically resumes
an import. Previewing an app-owned recovery JSON copy uses the same validation
and confirmation flow.

For a schema-v1 migration, recovery is instead a SQLite backup-API snapshot
verified before the transactional v2 migration. The recovery list marks it
as preserved, without an import operation or generation. Preview converts
verified v1 records into a bounded JSON selection with v2 defaults, without
changing the SQLite snapshot; the selection digest therefore differs from
the listed SQLite-byte digest. Above-limit copies remain available for offline
rollback even when JSON preview is unavailable. Preserve that copy and the displaced data directory before any
offline rollback. Never downgrade by editing `user_version`.
Both types live in the identity-specific app root's `backups` directory,
outside `data`: `pre-import` for JSON copies/manifests and `pre-migration`
for SQLite snapshots. An offline copy of `data` alone does not include them.

For collections beyond the portable byte limit, close Cue and preserve the
entire identity-specific data directory, including any sidecars, as described
in the README. Backups and recovery copies are not encrypted or cloud-synced.
