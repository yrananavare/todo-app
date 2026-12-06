# Cue milestone 1 acceptance

Evidence recorded on 5 December 2026 against the supplied M1 design baseline.
**The working implementation is not fully accepted:** the x64 baseline, native
minimized-window restoration, Narrator, and remaining manual visual/accessibility
checks below have not been verified. Browser emulation is not native OS evidence.

## Executed checks

All paths are relative to the implementation checkout; its toolchain directories
were prepended to PATH as documented in the README.

| Command | Result |
|---|---|
| `npm.cmd test` | 27 tests passed across 3 files |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd run build` | Passed; optimized frontend |
| `cargo test --manifest-path src-tauri\Cargo.toml --quiet` | 13 tests passed, including the subprocess crash worker |
| `cargo fmt --manifest-path src-tauri\Cargo.toml --check` | Passed |
| `cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` | Passed |
| `cargo build --manifest-path src-tauri\Cargo.toml --example lock-database --quiet` | Passed |
| `npm.cmd run native:test-build` | Passed; optimized native Windows ARM64 acceptance executable |
| `npm.cmd run native:build` | Passed; optimized normal-use Windows ARM64 executable, without an installer |

The native harness command was:

```powershell
node scripts\native-acceptance.mjs src-tauri\target\release\cue.exe <session-files>\native-run-6
```

`<session-files>` denotes this coding session's persistent artifact directory,
not a literal command argument. Native JSON, complete synthetic task snapshots,
and light/dark/narrow screenshots remain there, outside Git. Failed runs 1-3
and 5 are retained; run 4 and final run 6 succeeded. Run 5's attempted lost-response
injection did not replace Tauri's immutable invoke function, so it produced **no
native uncertainty evidence**. That unsupported injection was removed rather
than claimed as a pass. Uncertainty is tested at the adapter/UI and file-backed
storage levels required by T09.

After another `native:test-build`, run 7 used `--reopen` with run 6's evidence.
It compared all 1,105 synthetic records, including exact IDs, titles, timestamps,
revisions, and insertion order, without creating new captures. The complete
snapshot matched. The acceptance executable was then preserved in session
artifacts before rebuilding normal-use; `target\release\cue.exe` now has the
normal-use identity. Existing normal-use data was not opened or changed.

Run 6 exercised a real bundled app:

- Fresh-root initialization and three Enter/button captures, including duplicate
  titles and literal emoji/combining/RTL/HTML-looking text.
- Native dirty-close guard, complete process exit, then relaunch from a different
  working directory with exact ID/title/timestamp/revision/order comparison.
- A second same-identity process exited with code 0. Native minimization was not
  observed; restoration from minimized state is **not passed**.
- Unexpected create fields, an unpermitted window command, and a nonexistent SQL
  endpoint were rejected.
- An external SQLite write lock produced a bounded `DATABASE_BUSY` known failure.
  The native window continued painting, guarded pending close, preserved the
  draft/list, and saved exactly once after manual retry.
- A 241-scalar draft was retained and rejected; a 240-scalar unbroken title was
  saved. A 320-CSS-pixel WebView2 viewport had no horizontal page overflow.
- Light/dark token contrast checks met 4.5:1 for normal text and 3:1 for tested
  control/focus boundaries. Forced colors and reduced motion were **emulated**.
- No external HTTP(S) request was observed during covered interactions; external
  requests were blocked by the harness. OS-wide network disconnection and
  WebView2 runtime telemetry were not separately audited.

## Performance evidence

Windows 11 Enterprise ARM64 10.0.26200, Cobalt 100 CPU, approximately 64 GiB RAM,
optimized bundled native build; Node 26.14.0/npm 11.21.3, Rust 1.100.1 MSVC ARM64,
Tauri 2.13.0, WebView2 158.0.4370.61.

| Measurement | Run 6 | Design threshold |
|---|---|---|
| Full 1,000-task refresh/render after initialization | 61.3 ms | At most 1,000 ms |
| Capture-to-visible-commit p95, 100 captures after 5 warm-ups | 53.0 ms | At most 300 ms |

Timings cover validation, native IPC/commit, canonical row rendering, and the
next animation frame. Deliberate lock faults were excluded. These meet the
numeric targets on the **user-approved ARM64 alternative**, not the required
Windows 11 x64/SSD baseline. No x64 result is inferred.

## Acceptance traceability

| Scenario | Evidence and status | Requirements |
|---|---|---|
| T01 | Native fresh empty Inbox and blocked external HTTP; config/code require no remote service | R01, R02, R08 |
| T02 | Shared Unicode vectors, 1/240/241 boundaries, Rust invalid requests, UI Enter/button/paste/IME; native long-title boundaries | R03, R04 |
| T03 | File-backed exact Unicode restart, literal React text, malformed-surrogate rejection, native literal content | R04, R14, R15, R16 |
| T04 | Synchronous UI submission guard, same-ID replay/conflict, deliberate duplicates; native duplicates | R05, R09 |
| T05 | 1,001 file-backed records with tied/backward timestamps, read/reopen insertion order; full-list UI/native rendering | R06 |
| T06 | Native close/restart from another cwd preserves metadata; rebuilt same-identity verification passed; `native:dev` confirmed isolated `local.cue.desktop.dev` data while leaving `local.cue.desktop` untouched; concurrent dev/normal coexistence still unverified | R07, R10 |
| T07 | Disposable busy/read-only/page-limit full-disk faults; UI initial/refresh/write preservation; native busy/retry/painting | R08, R09, R18 |
| T08 | File-backed v0/v1, atomic migration failure, newer/unknown/corrupt/wrong-schema preservation, invalid-row blocking | R02, R11 |
| T09 | Lost acknowledgement with file-backed reopen/replay; UI late-result suppression, uncertainty retained through failed retry, canonical settlement and uncertain-close copy; typed adapter envelopes | R05, R07, R09, R20 |
| T10 | UI IME/Enter, focus, cancel, clean/dirty/pending/uncertain close and native dirty/pending guards; **Narrator and full native keyboard-only/Escape/focus-trap pass outstanding** | R03, R16, R20 |
| T11 | Native WebView screenshots, 320-CSS-pixel reflow with long title, contrast calculations; **640x480 manual review, actual OS light/dark/forced colors, 200% text zoom and native manual review outstanding** | R16, R17 |
| T12 | Main-only command ACL/CSP, typed request/response checks, native unauthorized-command rejection, allowlisted diagnostics, no task-content logging/storage shadow/remote assets found in source | R14, R15, R18 |
| T13 | Same-identity second process exits; configured data roots are distinct; **minimized restore/focus and concurrent dev/normal runtime proof outstanding** | R10, R13 |
| T14 | Optimized native ARM64 benchmark and real lock painting; blocking-worker source boundary; **x64 baseline outstanding** | R12, R21 |
| T15 | Official scaffold, approved per-user toolchain setup and restored project dependencies, actual scripts/builds/paths/recovery docs and lockfiles; clean-checkout `npm ci` not separately rerun | R19 |
| T16 | File-backed subprocess exits bypass destructors before commit and immediately after acknowledged commit; reopen proves atomic absence/presence | R07, R11 |

## Remaining acceptance gate

Run the benchmark on the specified Windows 11 x64 SSD baseline. On a native
interactive Windows desktop, verify minimized restore/focus and dev/normal
coexistence without modifying existing user data, then complete keyboard/Narrator,
200% text zoom, minimum-window, and actual system theme/forced-color checks.
Do not mark these requirements passed based on CSS inspection or emulation.

Capture is gated until native close handling has registered, preventing a capture
from being accepted before its close guard is ready. A regression test covers it.
No later-milestone feature or production fault-injection command was added.

## Review corrections - 6 December 2026

- Schema inspection now matches the literal reserved `sqlite_` prefix. File-backed
  regressions reject a v0 `sqlitex_history` table and a v1 `sqlitex_rewrite` trigger
  on both read and create, with the entire database file unchanged.
- UUID validation requires the RFC variant as well as version 4 and canonical
  text. Non-RFC captures fail before writing; an already-invalid persisted ID
  blocks the snapshot with `DATABASE_INVALID_DATA`, rather than reaching the
  frontend as an apparently valid record.
- Capture focus runs after the successful snapshot render enables the input.
  Empty/populated startup and initial-read retry are covered, including React
  StrictMode. Successful saves do not move focus out of an open close dialog.
- `native:test-build` uses its own `target\acceptance` directory and embeds
  `Cue (Acceptance)` in Windows product metadata. The harness checks that marker
  before launching any app, fails closed if inspection fails, and verifies the
  native title and acceptance database before capturing. Regressions prove
  normal/development/unmarked builds are refused without launching or preparing
  data, and that existing acceptance data is still protected.

Verification after these corrections: `npm.cmd test` passed 34 tests in 4 files;
the file-backed Rust suite passed 15 tests. TypeScript, rustfmt, strict all-target
Clippy, and both optimized native builds passed. The acceptance build left
the normal executable's SHA256 unchanged. Supplying the real normal-use binary
to the harness was rejected before app launch or evidence-directory creation.
The normal-use executable was then rebuilt with the fixes without launching it
or opening its database.

Native run 8 compared all 1,105 previously saved records with the historical
snapshot. Fresh run 9 confirmed initial input focus, rejected the non-RFC capture
ID, and repeated capture, native close/restart, lock recovery, and layout checks.
Run 10 reopened all 1,105 run-9 records with exact metadata and order preserved.
Evidence remains in this session's `native-run-8`, `native-run-9`, and
`native-run-10` artifact directories. Run 9 measured a 62.7 ms 1,000-task render
and 70.1 ms capture p95 on ARM64; these are not substituted for the x64 baseline.

Use the current README's `target\acceptance\release\cue.exe` commands for new
native runs; the earlier run 6/7 paths above are historical evidence. These
corrections do not waive the outstanding manual Windows and x64 acceptance gate.

## Design baseline resolutions and implementation fixes - 6 December 2026

The coordinator-owned design baseline artifacts outside this worktree remain
unchanged. The following engineering resolutions address ambiguities identified
during post-build review:

1. **Fail-open native close guard (R20, S01):** Removed unconditional Rust
   `api.prevent_close()`. The frontend uses Tauri's `getCurrentWindow().onCloseRequested`,
   so Tauri intercepts close only while the JS listener is attached. If `destroy()`
   rejects, the app detaches the listener, displays the diagnostic error, and
   fails open so the window is never trapped.
2. **Three-identity build and acceptance model (Sec. 1, Sec. 2, D01, T14):**
   Development runs use `npm.cmd run native:dev` (`local.cue.desktop.dev`),
   normal use builds `target\release\cue.exe` (`local.cue.desktop`), and
   optimized acceptance builds `target\acceptance\release\cue.exe`
   (`local.cue.desktop.acceptance`, verified by Windows product metadata).
3. **Diagnostic logging sink on Windows GUI builds (Sec. 10, R18):** Rust
   diagnostics now emit allowlisted `timestamp`, `operation`, `code`,
   `writeOutcome`, `diagnosticId`, schema versions, and `durationMs` to stderr
   and to a 256 KiB bounded `%LOCALAPPDATA%\<identity>\logs\diagnostics.log`
   file (single `.prev` rotation, non-fatal on I/O errors), excluding titles,
   SQL, launch arguments, and file paths.
4. **Clarified error, conflict, and refresh transitions (S06, S07, S09–S11, Sec. 9–10):**
   - `AppError::sql` maps unmatched engine errors to recoverable `INTERNAL_ERROR`
     instead of hard-stop `DATABASE_INVALID_DATA`, reserving `DATABASE_INVALID_DATA`
     for row/column decoding, type mismatches, and constraint violations.
   - `rollback_error` preserves specific underlying error codes alongside
     `writeOutcome: "unknown"` (falling back to `SAVE_UNCONFIRMED` only for
     generic internal errors).
   - `CAPTURE_ID_CONFLICT` preserves the draft and clears the conflicting capture
     ID (and successful Refresh clears non-unresolved attempts) so users can
     inspect and submit a new capture without editing the title away and back.
   - Recoverable refresh failures show the amber warning banner and keep capture
     enabled; write failures and S10/S11 structural failures use red error
     styling with state-specific headings; `SAVE_UNCONFIRMED` restores exact
     Section 9 copy without exposing internal engine names.
   - Startup `list()` avoids a duplicate full-table read; S01 initial load
     exposes `aria-busy="true"` with one always-mounted polite status region;
     startup no longer displays a premature `"Your Inbox is up to date."`
     banner; `#field-error` mounts an inner alert span for reliable announcements;
     `CloseGuard` restores focus to `#task-title` when the prior focused control
     was disabled or `document.body`.

Verification for this pass: `npm.cmd run native:dev` booted `Cue (Development)`
with zero CSP errors, focused `#task-title`, wrote only to
`local.cue.desktop.dev`, left `local.cue.desktop` byte-identical, captured a
task, and exited cleanly on `WM_CLOSE`. `npm.cmd test` passed 38 tests in 4
files; `cargo test --manifest-path src-tauri\Cargo.toml --locked --offline --quiet`
passed 21 tests (including `commands.rs` authorization/panic/poisoning and
`error.rs` diagnostic/rotation tests); TypeScript, rustfmt, strict all-target
Clippy, `native:test-build`, and `native:build` all passed. Native run 11
verified fail-open `onCloseRequested` close guards, initial focus, lock
recovery, layout/contrast, and `%LOCALAPPDATA%\local.cue.desktop.acceptance\logs\diagnostics.log`
privacy/timing (`62.6 ms` 1,000-task render, `47.4 ms` capture p95 on ARM64);
run 12 reopened all 1,105 records verbatim. Evidence remains in session
artifacts `native-dev-smoke`, `native-run-11`, and `native-run-12`. Normal-use
`target\release\cue.exe` was rebuilt without launching or opening its database.
