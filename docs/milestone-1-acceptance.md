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
| T06 | Native close/restart from another cwd preserves metadata; rebuilt same-identity verification recorded separately; runtime dev/normal coexistence still unverified | R07, R10 |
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

The only safety refinement to the design baseline is explicit capture-button
gating until native close handling has registered. This prevents a capture from
being accepted before its close guard is ready. A regression test covers it.
No later-milestone feature or production fault-injection command was added.
