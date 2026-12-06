# Cue

Cue is a Windows-first, offline personal task manager. Milestone 2 extends
durable title-only capture with explicit editing, notes, status, importance,
date-only deadlines, projects/tags, checklist items, archive and recoverable
Trash, scoped retrieval, and complete JSON backup/merge/replace restore.
No account, AI provider, or external service is required.

**Milestone acceptance is not complete.**
See [M2 coverage and evidence](docs/milestone-2-acceptance.md) and the preserved
[M1 evidence and remaining checks](docs/milestone-1-acceptance.md).
Windows ARM64 was verified with user approval; the specified x64 performance
baseline and some manual Windows checks remain unverified.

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
| `npm.cmd run native:test-build` | Optimized native acceptance executable with an isolated identity |
| `npm.cmd run native:m2-test-build` | Optimized M2 acceptance executable in a separate target/data identity |
| `npm.cmd run native:m2-test -- <exe> <unused evidence directory>` | Real native M2 UI, file-dialog and restore acceptance harness |

Build the normal-use executable and launch it:

```powershell
npm.cmd run native:build
if ($LASTEXITCODE -eq 0) { & .\src-tauri\target\release\cue.exe }
```

Normal-use builds write `src-tauri\target\release\cue.exe`; acceptance builds use
the separate `src-tauri\target\acceptance\release\cue.exe`, so they do not replace
the normal app. Use `native:dev`, not raw `tauri dev`, to keep development data separate.
M2 acceptance builds use `src-tauri\target\acceptance-m2\release\cue.exe` and
the distinct product `Cue (Acceptance M2)`.
The M2 harness also accepts `--review-gaps <prior JSON>` after its executable
and unused evidence-directory arguments for a read-only review of the preserved
measurement fixture. It checks native controls and checklist-confirmation
cancellation, then exports and verifies the unchanged full graph; it does not
repeat performance measurements or replace the dataset.
The acceptance build is marked `Cue (Acceptance)` in its Windows product metadata;
the harness rejects normal-use, development, and older unmarked binaries before
launching them.
This executable is not a signed installer or a verified public distribution.
Capture/listing in the bundled native executable needs no running Vite server.

Additional Rust checks:

```powershell
cargo fmt --manifest-path src-tauri\Cargo.toml --check
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings
```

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

Inbox is live open work with no project; All tasks is every live task including
Done; Upcoming is live open work with any deadline, including overdue and
distant dates. Projects include live Done work and separate open/completed
counts. Completed, Archived and Trash have their own explicit scopes.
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

## Architecture and data

React owns presentation and transient form state. A typed adapter checks native
response/error shapes; Rust owns domain validation and persistence. The only
application commands cover typed capture/query/detail/catalog, task/group
mutations, durable receipt reads, and scoped backup/import/recovery. They require the main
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
| Acceptance `local.cue.desktop.acceptance` | `%LOCALAPPDATA%\local.cue.desktop.acceptance\data\cue.sqlite3` |
| M2 acceptance `local.cue.desktop.acceptance.m2` | `%LOCALAPPDATA%\local.cue.desktop.acceptance.m2\data\cue.sqlite3` |

The single-instance plugin uses the configured identity. A second same-identity
launch exits and requests restore/focus of the existing window. Different build
identities have different data roots.

Schema v2 owns tasks, projects, tags, task-tag links, checklist items, dataset
metadata and operation receipts. An exact recognized v1 database is preserved
with a verified SQLite backup-API snapshot before transactional migration.
M1 identities/titles/timestamps/revisions/capture order remain intact. Unknown
or newer schemas fail closed; there is no destructive reset or repair.
The connection verifies the
owned schema, `quick_check`, DELETE rollback journaling, `synchronous=FULL`,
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
requires explicit conflict/taxonomy choices. Replace adopts the entire graph,
including empty backups, only after exact `REPLACE` confirmation.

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

The M1 harness/evidence remains preserved for its original capture-only build.
The M2 harness uses a separate disposable acceptance identity, real WebView2/CDP,
native Open/Save dialog automation, and PID-specific Windows close requests.
The historical M1 harness also uses an external SQLite lock helper. Neither exposes
test commands in the app or fills the user's disk. It refuses existing acceptance
data for a fresh run: preserve that directory before starting another run.
Before starting any app it verifies the compiled Windows product metadata;
before capturing it also checks the native window title and the newly initialized
acceptance database. Identity inspection failures stop the run without launching.

```powershell
npm.cmd run native:m2-test-build
node scripts\native-m2-acceptance.mjs src-tauri\target\acceptance-m2\release\cue.exe C:\CueEvidence\m2-run-1
# Verify the same dataset after a rebuild without changing prior evidence:
node scripts\native-m2-acceptance.mjs src-tauri\target\acceptance-m2\release\cue.exe C:\CueEvidence\m2-run-2 --reopen C:\CueEvidence\m2-run-1\native-m2-acceptance.json
```

Choose an unused evidence directory and an unused acceptance data root. Do not
point the harness at a normal-use executable. It enables loopback inspection
port 9432 for M2 (9431 in the historical M1 harness) only in the launched test process, blocks external HTTP(S) during
covered interactions, and closes the app afterward. Keep the inspection endpoint
local and do not enable it for everyday use.

## Milestone limits

M2 does not include daily planning, Today/focus/effort/capacity, Waiting/blocked
and follow-ups, guided review, recurrence, reminders/tray, AI, external
integrations, cloud sync, collaboration, updates, installer/signing, or public
distribution. Planning/review and Waiting workflows belong to M3; natural-language
capture/AI belong to later milestones and installer/distribution to M6.
There are no disabled placeholders promising these features.
