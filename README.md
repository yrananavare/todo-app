# Cue

Cue is a Windows-first, offline personal task manager. Milestone 3 adds
deliberate daily plans, optional effort/capacity, flexible focus picks,
advisory WIP, Waiting/follow-ups, Someday and resumable daily/weekly reviews
to the durable M2 task-management and backup/restore foundation.
No account, AI provider, or external service is required.

**M3 is implemented; milestone acceptance is not complete.**
See [M3 coverage and evidence](docs/milestone-3-acceptance.md), the preserved
[M2 evidence](docs/milestone-2-acceptance.md), and
[M1 evidence and remaining checks](docs/milestone-1-acceptance.md).
The isolated optimized ARM64 app passed the covered native workflows and
full-graph restart. Required x64/input-to-render performance and manual
Windows accessibility/window/theme gates remain unverified.

The [requirements and acceptance criteria](docs/milestone-3-requirements.md),
[complete technical and interaction design](docs/milestone-3-design.md), and
[interactive screen reference](docs/milestone-3-preview.html) remain available.
The HTML reference is still fictional and memory-only, not the native app.

## Windows setup

Prerequisites are Node.js/npm, Rust with the MSVC toolchain, Microsoft C++ build
tools with the Windows SDK and matching architecture tools, and WebView2.
Installing or changing system prerequisites requires separate approval; project
scripts do not install them. SQLite is bundled by rusqlite; no SQLite service,
WSL, Docker, or separately deployed Node service is needed.

Verified environment: Windows 11 Enterprise ARM64 (10.0.26200), Node 26.14.0,
npm 11.21.3, Rust/Cargo 1.100.1 (`aarch64-pc-windows-msvc`), Visual Studio
Enterprise 2026 with ARM64 C++ tools, and WebView2 158.0.4370.61. Node and Rust
were installed per-user with explicit approval, without changing persistent PATH.
Windows x64 is the intended baseline, not a verified build here. Linux/macOS are
not supported or tested releases.

Run in the checkout using PowerShell:

```powershell
node --version
npm.cmd --version
rustc --version
cargo --version
npm.cmd ci
npm.cmd run native:dev
```

For the approved per-user tool locations used during this implementation, prepend
them in each new shell if they are not already on PATH:

```powershell
$env:PATH = "$env:LOCALAPPDATA\Programs\CueBuildTools\node-v26.14.0-win-arm64;$env:USERPROFILE\.cargo\bin;" + $env:PATH
```

Use the stable MSVC toolchain and its `rustfmt` and `clippy` components. If a
prerequisite is missing, stop and arrange its installation rather than treating
the browser preview as a substitute for a native build.

| Command | Purpose |
|---|---|
| `npm.cmd run native:dev` | Native development app with the isolated development identity and loopback Vite |
| `npm.cmd run dev` | Vite only; task IPC requires Tauri and does not work as a standalone web app |
| `npm.cmd run typecheck` | Strict TypeScript check |
| `npm.cmd test` | Vitest/React Testing Library tests |
| `npm.cmd run test:rust` | File-backed Rust storage and crash tests |
| `npm.cmd run build` | TypeScript check and optimized frontend assets |
| `npm.cmd run native:build` | Optimized native normal-use executable, no installer bundle |
| `npm.cmd run native:test-build` | Current M3 acceptance build, isolated from normal-use and historical M1/M2 data |
| `npm.cmd run native:m3-test-build` | Explicit M3 acceptance build in `target\acceptance-m3` |
| `npm.cmd run native:m3-test -- <exe> <unused evidence directory>` | Native M3 migration, planning/review/UI, file-dialog and restore harness |

Close any older same-identity Cue instance before launching a new build.
The first M3 startup upgrades an exact v1/v2 database only after preserving a
verified recovery copy. Do not run an older executable against upgraded data.
Build the normal-use executable and launch it deliberately:

```powershell
npm.cmd run native:build
if ($LASTEXITCODE -eq 0) { & .\src-tauri\target\release\cue.exe }
```

Normal-use builds write `src-tauri\target\release\cue.exe`; acceptance builds use
the separate `src-tauri\target\acceptance-m3\release\cue.exe`, so they do not replace
the normal app. Use `native:dev`, not raw `tauri dev`, to keep development data separate.
The current acceptance product is **`Cue (Acceptance M3)`**. The harness
rejects normal-use, development and M1/M2 executables before preparing data.
The builder rejects `--milestone-2` (including `native:m2-test-build`) so new
schema-v3 code cannot accidentally upgrade preserved M2 acceptance fixtures.
Historical harnesses are retained for their matching preserved binaries;
rebuilding historical milestones requires their matching source revision.
This executable is not a signed installer or a verified public distribution.
Capture/listing in the bundled native executable needs no running Vite server.
The executable embeds its frontend: after UI changes, rebuild with
`npm.cmd run native:build`. Running `npm.cmd run build` alone updates `dist`,
not an existing `cue.exe`.

Additional Rust checks:

```powershell
cargo fmt --manifest-path src-tauri\Cargo.toml --check
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings
```

## Interface

Cue has a grouped sidebar (Today; Tasks; Projects; Review; Library; then Planning
settings, Manage groups and Backup & restore), one capture bar above every task
screen, and a compact task list whose rows show deadline, plan, importance, project,
tags and checklist progress as chips. Filters live in a collapsed **Filters** panel
next to search, and active filters appear as removable chips. The sidebar becomes
an icon rail below 900 px and a **Menu** disclosure below 641 px. Colors follow the
Windows light/dark setting, with forced-colors and reduced-motion support. The
keyboard icon in the page header lists the shortcuts (Ctrl+N, Ctrl+F, Ctrl+S, Esc).
Design tokens live in `src/styles/tokens.css`; the [audit](docs/ui-audit.md) and
[design and evidence](docs/ui-modernization.md) describe the redesign.

## Capture and persistence

Enter or **Add to Inbox** submits a title in any task view; Ctrl+N focuses capture. Titles are trimmed
with Unicode `White_Space`, then must contain 1-240 Unicode scalar values.
Internal C0/C1 controls and line/paragraph separators are rejected, including
multiline paste. Emoji, combining sequences, RTL text, interior spaces, and
HTML-looking text are preserved literally. No UTF-16 `maxlength` or truncation
is used.

Saving is pessimistic: the draft and previous Inbox remain visible until Rust
confirms SQLite commit. Success clears the draft, adds the canonical row, and
returns focus. Duplicate titles are deliberate new captures. Each mutation
has a UUID operation ID and request dataset epoch. The exact normalized intent
is hashed and durably receipted: retrying the same operation returns its original
acknowledgement, not a stale copy of a subsequently edited task. Reusing an
operation ID for changed intent conflicts without overwriting.

Known failures keep the draft editable and offer a manual retry. A
revision/intent conflict preserves the draft for explicit review and reapply.
Recoverable refresh
failures warn that the visible list is stale while preserving your draft and
capture availability; structural database errors disable writes. An uncertain
save keeps the exact draft selectable but read-only and retries the same operation,
preserving any specific underlying error code alongside `writeOutcome: "unknown"`.
A failed retry does not erase earlier uncertainty. Closing dirty, pending, or
uncertain state requires confirmation; closing a clean Inbox does not save again.
Close interception is active only while the UI listener is attached (and detaches
if closing fails), so startup or window errors fail open rather than trapping
the window.
Drafts exist only in memory and can be lost on process/OS crash or confirmed
discard. After closing an uncertain save, reopen and inspect canonical data
before capturing that task again: the memory-only pending intent is no longer
available. Recovery manifests retain the identity of import operations for
durable outcome reconciliation.

## Manual task management

Open a title to edit the aggregate, then explicitly Save or Cancel. Notes are
plain text, normalize CR/CRLF to LF, preserve whitespace and trailing newlines,
and allow at most 10,000 Unicode scalars. A deadline is a valid Gregorian date,
not a time or an inferred plan. Importance is independent of status/deadline.
Done requires all checklist items complete; composite completion and reopening
to add/uncheck an incomplete item require explicit consent.
The native boundary enforces that consent even when the draft already selects
an open status.

Archive preserves status/content. Delete moves the entire aggregate to durable
Trash, with no purge/expiry. Undo and later Restore clear only the Trash state:
an archived Done task returns archived and Done, not to Inbox. Groups can be
created, renamed, assigned and removed without deleting tasks. Names preserve
display spelling but are unique by NFC/full Unicode casefold; removal includes
assignments in Completed, Archived and Trash.

Inbox is live open **active-mode** work with no project; Waiting and Someday
have their own views. All tasks is every live task, including Done and every
work mode. Upcoming is live open work with any deadline, including Waiting,
Someday, overdue and distant dates. Projects retain open/completed counts
and add actionable/waiting counts. Completed, Archived and Trash keep their
explicit lifecycle scopes.
Literal title/notes search never treats `%` or `_` as SQL wildcards. Search
debounces 150 ms (Enter/clear is immediate); status, importance, project, tag
and due filters compose. Stable sorts and generation-bound 100-row pagination
retrieve the complete result rather than hiding a cap. Due buckets refresh
without rewriting date-only content.

Draft navigation, closing and destructive actions are guarded. Revision/epoch
conflicts never silently overwrite; compare canonical and drafted content,
then explicitly choose fresh-revision reapply. Ctrl+F focuses scoped search,
Ctrl+S saves the editor, Escape takes a safe cancel/dirty guard path, and
checklist ordering has labelled Move up/Move down buttons.
Edits retain the dataset epoch and generation they were based on. An independent
capture does not silently rebase an unsaved editor draft; review the refreshed
task/group choices before reapplying it. Failed or unconfirmed Save-and-continue
cancels its queued navigation, even if a later exact-intent retry succeeds.

## Planning, Waiting, and reviews

Today contains only deliberately selected work. **Plan day** stages date,
ordered selections, focus and optional capacity until explicit Save/Cancel.
A task has at most one planned date. Moving it previews both source and target
and commits them together; uncompleted older assignments remain Carryovers
until explicitly moved or removed. Deadlines, planned dates and follow-ups
never substitute for one another. Capture still adds only to Inbox.

Effort is optional whole minutes (1-1,440); a day's capacity is optional
0-1,440 minutes, with no assumed eight-hour default. Full-day load includes
completed, waiting and unavailable reservations. Unknown estimates stay
unknown, not zero. Focus defaults to three and WIP to an advisory three;
overbooking and extra focus picks warn without blocking capture or saving.
WIP includes started waiting work across all plans/projects/filters.

Waiting requires a plain-text blocking reason and can have a follow-up date.
Resolving it clears the blocker/follow-up, not its started state or deadline.
Someday is separate from active commitments. Deferring started/planned work
requires explicit stop/unplan consent; activation never silently plans it.
Archive/Trash preserve reservations, which remain labelled and included in
capacity until explicitly removed. Removing a plan link is not task deletion
and does not edit Trash content; restoring a task does not recreate a separately
removed reservation.

Daily and weekly reviews are user-opened workflows. They cover carryovers,
deadlines, Inbox, waiting items, Someday, stale work and projects without an
actionable next action. Each chosen action commits independently with its
checkpoint; cancelling later does not undo earlier saved actions. Continue
after restart or explicitly start fresh. Changed candidates reappear; finish
reports distinct remaining items instead of claiming every step was resolved.

The stale default is **7 local calendar days**, configurable in Planning
settings; zero disables stale flags only. Starting, reopening, checking a
previously incomplete checklist item, completing or explicitly marking progress
resets progress time. Cosmetic edits, planning, Waiting changes and review
Keep do not. Existing pre-M3 tasks use creation/completion dates because earlier
progress history was not recorded. Plans are current intentions, not timesheets
or immutable historical analytics.

Planner, task and capture drafts remain independent. Native read-only draft
previews calculate capacity and validate source/target consequences; Save
revalidates them. Revision/generation conflicts retain drafts for explicit
comparison/reapply. Ctrl+S saves the active editor, planner or settings, not a
hidden pane. No recurring scheduler, reminder, timer or AI agent is running.

## Architecture and data

React owns presentation and transient form state. A typed adapter checks native
response/error shapes; Rust owns domain validation and persistence. The only
application commands cover typed capture/query/detail/catalog, task/group,
plan/settings/review mutations, read-only draft previews, durable receipt reads,
and scoped backup/import/recovery. They require the main
window and run all SQLite opening, migration, integrity checks, transactions,
and lock waits on a blocking worker. A serialized connection is discarded after
failure and safely reopened on retry.

The capability grants only application commands, event listen/unlisten, and window
destroy for the close guard. No generic SQL, arbitrary path, filesystem, shell,
or opener command is exposed. Production CSP excludes remote assets. Development
CSP adds only the loopback Vite/HMR authority needed by tooling.

Tauri resolves per-user local app data, independently of the checkout or working
directory:

| Identity | Windows database path |
|---|---|
| Normal-use `local.cue.desktop` | `%LOCALAPPDATA%\local.cue.desktop\data\cue.sqlite3` |
| Development `local.cue.desktop.dev` | `%LOCALAPPDATA%\local.cue.desktop.dev\data\cue.sqlite3` |
| Historical M1 acceptance `local.cue.desktop.acceptance` | `%LOCALAPPDATA%\local.cue.desktop.acceptance\data\cue.sqlite3` |
| Historical M2 acceptance `local.cue.desktop.acceptance.m2` | `%LOCALAPPDATA%\local.cue.desktop.acceptance.m2\data\cue.sqlite3` |
| M3 acceptance `local.cue.desktop.acceptance.m3` | `%LOCALAPPDATA%\local.cue.desktop.acceptance.m3\data\cue.sqlite3` |

The single-instance plugin uses the configured identity. A second same-identity
launch exits and requests restore/focus of the existing window. Different build
identities have different data roots.

Schema v3 extends the M2 tables with task work-mode/progress fields, day plans,
unique reservations, planning settings and local review runs/marks. Exact v1/v2
databases are preserved with verified SQLite backup-API snapshots before
transactional upgrade. Old content, relationships, revisions, sequence high-water
and legacy receipt bytes are retained; v2 epoch/generation are unchanged by
the migration. Unknown/newer schemas fail closed, without reset or repair.
The connection verifies the owned schema and integrity,
DELETE rollback journaling, `synchronous=FULL`,
foreign keys, and a 3,000 ms busy timeout. Explicit transactions only acknowledge
successful commit. Durability also depends on filesystem/device guarantees.

## Backup, recovery, and privacy

Cue does not encrypt SQLite, synchronize data, or schedule backups. Other
processes with access to your user profile can read the database. Protect the
Windows account/device and keep backups appropriately private. Task content is not stored in localStorage, sent to AI, or included in Cue
diagnostic logs. Diagnostics use stable codes/IDs, write outcomes, schema
versions, and timings only. In addition to stderr output, native runs append
allowlisted failure lines to `%LOCALAPPDATA%\<identity>\logs\diagnostics.log`
(rotated at 256 KiB into `diagnostics.log.prev`, omitting task titles, SQL,
launch arguments, and user directory paths; unwritable log paths never fail a
task operation). The expandable in-app Technical details panel displays the
resolved local database path on-device for recovery.

Use **Backup & restore** to export a consistent full-collection JSON snapshot
through the native Save dialog. Publication is atomic and verified; cancellation
is not success. Import uses the native Open dialog and validates the entire file
before any applicable preview. Default Merge retains absent local records and
requires explicit task/taxonomy, date-plan, assignment and settings conflict
choices. Exports are portable format **v2**, including all plans and settings.
Old v1 Merge preserves M3-only fields absent from that file; v1 Replace clearly
warns that plans/checkpoints are cleared and planning defaults reset.
Replace adopts the entire graph, including empty backups, only after exact
`REPLACE` confirmation. Local review checkpoints are not a portable journal;
task progress/review timestamps are portable.

Both modes require a verified pre-import recovery copy and manifest before
mutation, and apply data/receipts/epoch/generation transactionally. Any intervening
change invalidates the preview. Recovery copies are plaintext, are never
automatically deleted, and can be previewed without automatically applying.
See [portable format, limits and metadata rules](docs/backup-format.md).
App-owned recovery artifacts live in the matching identity's **`backups`**
directory beside `data`: `backups\pre-import` for JSON copies and manifests,
and `backups\pre-migration` for verified SQLite migration snapshots.

For a consistent backup, close Cue completely and ensure no same-identity writer
is running. Copy the **entire `data` directory**, retaining any SQLite journal,
WAL, or SHM sidecars; copying only the main file while it is open is unsafe.
For example, after closing normal-use Cue:

```powershell
$source = Join-Path $env:LOCALAPPDATA 'local.cue.desktop\data'
$backupParent = Join-Path $env:USERPROFILE 'Documents\CueBackups'
New-Item -ItemType Directory -Path $backupParent -Force | Out-Null
$destination = Join-Path $backupParent (Get-Date -Format 'yyyyMMdd-HHmmss-ffff')
Copy-Item -LiteralPath $source -Destination $destination -Recurse -ErrorAction Stop
```

Use the matching identity's directory for development/acceptance backups.
The example copies the dataset, not its sibling recovery artifacts. Preserve
the matching `backups` directory separately when retaining recovery history.
Do not remove sidecars during recovery. Preserve the original directory and work
on copies. A newer schema requires a compatible/newer Cue build, not a downgrade,
`user_version` edit, or deletion. Unknown schema, corrupt data, and invalid task
rows block the entire read instead of silently skipping tasks or resetting an
empty Inbox. Restore a known-good complete backup only while Cue is closed and
after preserving the displaced data. There is no automatic repair/reset button.

## Native acceptance harnesses

The M3 harness uses real WebView2/CDP, native Open/Save dialogs and PID-scoped
Windows automation. It verifies compiled product metadata before preparing data,
then verifies the window and isolated database before test writes. A fresh run
refuses any existing M3 root or evidence directory. It creates a frozen M2
database only in that new root, verifies the real startup migration and
legacy receipt replay, then exercises M3 workflows and a 10,000-task restore.
It uses Node's built-in `node:sqlite` for the isolated migration fixture;
the verified Node 26 toolchain supports it. No production fault-injection
commands are exposed and no normal-use/M1/M2 dataset is a test input.

```powershell
npm.cmd run native:m3-test-build
node scripts\native-m3-acceptance.mjs src-tauri\target\acceptance-m3\release\cue.exe C:\CueEvidence\m3-run-1
# Verify the same dataset after a rebuild without changing prior evidence:
node scripts\native-m3-acceptance.mjs src-tauri\target\acceptance-m3\release\cue.exe C:\CueEvidence\m3-reopen-1 --reopen C:\CueEvidence\m3-run-1\native-m3-acceptance.json
# Continue from that profile with the ARM64 closure phases (no new fixture is created):
node scripts\native-m3-acceptance.mjs src-tauri\target\acceptance-m3\release\cue.exe C:\CueEvidence\m3-arm64-1 --extend C:\CueEvidence\m3-run-1\native-m3-acceptance.json lock,keyboard,daily,weekly
```

`--extend <prior evidence JSON> <phase[,phase...]>` first proves that the profile
still holds exactly the prior run's complete graph, then runs the named phases
from [native-m3-arm64.mjs](scripts/native-m3-arm64.mjs): `measure` (trusted-input
latency series, 100 samples after five warm-ups), `lock` (external SQLite write
lock and denied journal creation while the packaged window saves or reads,
checking painting, 100-ms pending feedback, one-commit retry), `keyboard`
(Tab/Shift+Tab/Enter/Space/Escape/Ctrl+S journeys through planner, settings and
review), `daily` and `weekly` (review journeys through the real UI, including
restart and resume) and `replace-v1` (v1 Replace through the UI, then restoring
the 10,000-task graph). Phases create only synthetic tasks and retire them, and
inject faults from outside the app (a lock held by the harness; an ACL denial
restored from the exactly captured descriptor), so no production fault API
exists. Each phase mutates the profile, so restore the preserved profile before
repeating a phase or chain it through the previous run's evidence file.
`CUE_M3_SAMPLES`, `CUE_M3_WARMUPS` and `CUE_M3_ONLY=<series,...>` shorten a run
while debugging; the evidence is then not a complete phase.
Choose an unused evidence directory and an unused acceptance data root. Do not
point the harness at a normal-use executable. It enables loopback inspection
port 9433 only in the launched M3 test process, blocks external HTTP(S) during
covered interactions, and closes the app afterward. Keep the inspection endpoint
local and do not enable it for everyday use. Successful `--reopen` evidence must
match this exact identity and full saved graph. Preserve failed fixtures rather
than deleting/replacing them to get a clean result. Historical M1/M2 harnesses
and evidence remain associated with their original binaries and ports 9431/9432.

## Milestone limits

M3 does not include AI/natural-language capture, recurrence, reminders/tray,
time tracking/calendar scheduling, external integrations, cloud sync,
collaboration, updates, installer/signing or public distribution.
AI proposal interfaces/provider integration remain M4/M5; packaging and
distribution remain M6. Linux/macOS and the outstanding native release gates
are not claimed as passed.
There are no disabled placeholders promising these features.
