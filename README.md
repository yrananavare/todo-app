# Cue

Cue is a Windows-first, offline personal task Inbox. Milestone 1 captures a title,
shows every saved task, and persists acknowledged captures across native app
close/restart. No account, AI provider, or external service is required.

**Implementation is build-tested, but milestone acceptance is not complete.**
See [acceptance evidence and remaining checks](docs/milestone-1-acceptance.md).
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

Build the normal-use executable and launch it:

```powershell
npm.cmd run native:build
if ($LASTEXITCODE -eq 0) { & .\src-tauri\target\release\cue.exe }
```

Normal-use builds write `src-tauri\target\release\cue.exe`; acceptance builds use
the separate `src-tauri\target\acceptance\release\cue.exe`, so they do not replace
the normal app. Use `native:dev`, not raw `tauri dev`, to keep development data separate.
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

Enter or **Add task** submits a title; Ctrl+N focuses capture. Titles are trimmed
with Unicode `White_Space`, then must contain 1-240 Unicode scalar values.
Internal C0/C1 controls and line/paragraph separators are rejected, including
multiline paste. Emoji, combining sequences, RTL text, interior spaces, and
HTML-looking text are preserved literally. No UTF-16 `maxlength` or truncation
is used.

Saving is pessimistic: the draft and previous Inbox remain visible until Rust
confirms SQLite commit. Success clears the draft, adds the canonical row, and
returns focus. Duplicate titles are allowed. Each capture receives one UUID v4
that retries reuse; the same ID/title returns the original record, while a
changed title under the same ID conflicts without overwriting it.

Known failures keep the draft editable and offer a manual retry. A
`CAPTURE_ID_CONFLICT` preserves the draft and clears the conflicting capture ID
so you can refresh the Inbox and submit it as a new capture. Recoverable refresh
failures warn that the visible list is stale while preserving your draft and
capture availability; structural database errors disable writes. An uncertain
save keeps the exact draft selectable but read-only and retries the same capture,
preserving any specific underlying error code alongside `writeOutcome: "unknown"`.
A failed retry does not erase earlier uncertainty. Closing dirty, pending, or
uncertain state requires confirmation; closing a clean Inbox does not save again.
Close interception is active only while the UI listener is attached (and detaches
if closing fails), so startup or window errors fail open rather than trapping
the window.
Drafts exist only in memory and can be lost on process/OS crash or confirmed
discard. After closing an uncertain save, reopen and inspect the Inbox before
capturing that task again: the memory-only capture ID is no longer available.

## Architecture and data

React owns presentation and transient form state. A typed adapter checks native
response/error shapes; Rust owns domain validation and persistence. The only
application commands are `list_tasks` and `create_task`. They require the main
window and run all SQLite opening, migration, integrity checks, transactions,
and lock waits on a blocking worker. A serialized connection is discarded after
failure and safely reopened on retry.

The capability grants only these commands, event listen/unlisten, and window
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

The single-instance plugin uses the configured identity. A second same-identity
launch exits and requests restore/focus of the existing window. Different build
identities have different data roots.

Schema v1 has one STRICT `tasks` table: an AUTOINCREMENT insertion sequence,
unique UUID ID, title, RFC3339 UTC millisecond capture timestamp, and positive
revision (initially 1). Every row belongs to the Inbox. The full list is ordered
by descending insertion sequence, not wall-clock time; there is no 1,000-row cap.
Schema and `user_version=1` migrate transactionally. The connection verifies the
owned schema, `quick_check`, DELETE rollback journaling, `synchronous=FULL`,
foreign keys, and a 3,000 ms busy timeout. Explicit transactions only acknowledge
successful commit. Durability also depends on filesystem/device guarantees.

## Backup, recovery, and privacy

Cue does not encrypt SQLite, synchronize data, or make automatic backups. Other
processes with access to your user profile can read the database. Protect the
Windows account/device and keep backups appropriately private. Task content is not stored in localStorage, sent to AI, or included in Cue
diagnostic logs. Diagnostics use stable codes/IDs, write outcomes, schema
versions, and timings only. In addition to stderr output, native runs append
allowlisted failure lines to `%LOCALAPPDATA%\<identity>\logs\diagnostics.log`
(rotated at 256 KiB into `diagnostics.log.prev`, omitting task titles, SQL,
launch arguments, and user directory paths; unwritable log paths never fail a
task operation). The expandable in-app Technical details panel displays the
resolved local database path on-device for recovery.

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
Do not remove sidecars during recovery. Preserve the original directory and work
on copies. A newer schema requires a compatible/newer Cue build, not a downgrade,
`user_version` edit, or deletion. Unknown schema, corrupt data, and invalid task
rows block the entire read instead of silently skipping tasks or resetting an
empty Inbox. Restore a known-good complete backup only while Cue is closed and
after preserving the displaced data. There is no automatic repair/reset button.

## Native acceptance harness

The harness uses a disposable acceptance identity, real WebView2/CDP, PID-specific
Windows close requests, and an external SQLite lock helper. It never exposes
test commands in the app or fills the user's disk. It refuses existing acceptance
data for a fresh run: preserve that directory before starting another run.
Before starting any app it verifies the compiled Windows product metadata;
before capturing it also checks the native window title and the newly initialized
acceptance database. Identity inspection failures stop the run without launching.

```powershell
npm.cmd run native:test-build
cargo build --manifest-path src-tauri\Cargo.toml --example lock-database
node scripts\native-acceptance.mjs src-tauri\target\acceptance\release\cue.exe C:\CueEvidence\run-1
# After another acceptance build, verify all prior metadata without new captures:
node scripts\native-acceptance.mjs src-tauri\target\acceptance\release\cue.exe C:\CueEvidence\run-2 --reopen C:\CueEvidence\run-1\native-acceptance.json
```

Choose an unused evidence directory and an unused acceptance data root. Do not
point the harness at a normal-use executable. It enables loopback inspection
port 9431 only in the launched test process, blocks external HTTP(S) during
covered interactions, and closes the app afterward. Keep the inspection endpoint
local and do not enable it for everyday use.

## Milestone limits

M1 has no editing, completion, deletion, projects/tags, dates, planning/reviews,
AI, accounts/sync, automatic updates, installer, signing, or public distribution.
Future navigation and disabled feature placeholders are intentionally absent.
