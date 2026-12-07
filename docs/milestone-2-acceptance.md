# Milestone 2 implementation and acceptance

**M2 is implemented and integrated; milestone acceptance is not complete.**
The original integrated baseline passed 78 frontend/safety tests and 54 Rust
tests (one additional profile is explicitly ignored by default and was run
separately). The combined-read follow-up passes 53 focused frontend/authority
tests and four file-backed read/cursor regressions, plus production builds and
strict Rust linting. The subsequent browse-filter conformance correction passes
65 focused frontend tests and TypeScript/Vite checks. The optimized isolated native evidence and separate reopen
pass the covered functional flows below. Mocked UI and
browser prototypes are not counted as native evidence. The specified x64
performance baseline and manual Windows gates remain open.

The implementation extends the merged M1 baseline
`9614c995122eca9ec4231f14c2a904e05a015cdc`, not a second scaffold. The source
design's 40 requirements and 32 scenarios remain the full selected scope.

The subsequent goal-to-implementation review below corrects additional
concurrency, consent, import-review and keyboard-flow gaps. Earlier build and
performance results remain historical evidence, not measurements of the newly
corrected flows.

## Requirement coverage map

| Requirements | Implementation surface / evidence |
|---|---|
| R01-R02 | `src\App.tsx`, `src\components\TaskEditor.tsx`, canonical `title.ts`/`m2.ts` validation; capture/edit draft and failure UI regressions |
| R03-R05 | Explicit status/importance/date editor; native Gregorian validation, independent fields, due windows and Upcoming sorting tests |
| R06-R07 | `Groups.tsx`; native normalization/conflict/referential tests and native create/rename/assign/remove flow |
| R08 | Aggregate checklist edit/reorder/remove with keyboard focus preservation, explicit completion/reopen confirmation; focused Done checklist regressions |
| R09-R10 | Native composite completion, archive, Trash, Undo, unarchive and exact task state after restart; file-backed lifecycle tests |
| R11-R14 | Native exact predicates/Unicode/composed-filter tests, every sort reaching all 1,001 records exactly once, native 10,000-row pagination, and frontend multi-tag/contextual deadline/status conformance regressions |
| R15-R17 | Separate capture/editor drafts, safe modal/window close, revision comparison/reapply, exact-intent mutation gate and receipt checks; pending/uncertain/delayed read regressions |
| R18-R19 | Native Save/export/cancellation, explicit Archived Done/Trash/checklist export, SHA-256 verification and exact full-graph roundtrip; file-backed atomic publication failure test |
| R20-R24 | Strict parser/plans/transactions; real Open-selected merge with explicit taxonomy/task conflicts and absent-local preservation, then 10,000-task replace |
| R25-R28 | Generation-bound Apply, required recovery identity, verified pre-import graph, receipt lookup/replay, and subprocess termination/IO fault tests |
| R29-R32 | Exact-v1 migration/recovery/seeded receipts and failure atomicity; schema, main-window authority, worker panic and bounded lock tests |
| R33 | Literal React rendering, memory-only drafts, CSP/allowlisted diagnostics; hostile Unicode capture and no external HTTP(S) during native covered flows |
| R34-R36 | Native-dialog focus safety, labelled controls/live status, keyboard/reflow/theme CSS, truthful loading/error/stale/unknown states; full Narrator/system checks still open |
| R37 | Complete trusted-input ARM64 capture/edit/complete and submitted-search measurements below; final samples are below 300 ms, but capture varied above that bound in a preliminary run and the required x64 baseline remains unverified |
| R38 | Separate M2 acceptance identity/target, fail-closed product verification before launching/data preparation; normal-use and prior M1 datasets remain out of scope for testing |
| R39-R40 | README commands/storage/recovery; `backup-format.md`; this evidence register; later milestones explicitly excluded |

IDs in this table abbreviate `M2-R01` through `M2-R40`.

## Section 4 browse-filter conformance

The frontend `Query` uses a typed `tagIds` collection, passed intact as the
existing native tag-array filter by both standalone and combined reads. Browse
offers labelled checkboxes in a bounded, scrollable fieldset explicitly stating
**any selected tag**. Unchecking removes one selection; removed taxonomy entries
remain explicitly clearable rather than becoming hidden filters. Filter counts,
empty states, independent Clear search/Clear filters, combined clearing, and view
navigation use the collection. Native OR-within-tags, AND-between-dimensions,
authoritative matching totals, snapshot identity and cursor guards are unchanged.

Inbox and Upcoming offer Todo/In progress only; Completed displays a disabled
**Done only** status control with an explanation. All tasks, projects, Archived
and Trash retain all applicable statuses. View changes reset filters, and query
scope changes remove incompatible status selections.

Live scopes offer **Overdue (open)**; Completed, Archived and Trash offer
**Past deadline** instead. All scopes expose future deadlines and retain today,
next-seven-day, later and no-deadline choices. Active filter summaries use these
labels. Past deadlines on archived, trashed or Done rows are historical, not
active overdue commitments. Search all tasks preserves compatible filters but
clears a historical past-deadline filter when moving to the live All tasks scope,
so no unavailable menu value remains selected.

Validation for this correction: `src\App.test.tsx` and `src\lib\m2.test.ts`
passed 65 tests using Vitest with two workers; `npm.cmd run typecheck` and
`npm.cmd run build` passed. `npm.cmd run native:build` also produced the optimized
normal executable with the corrected frontend assets; it was not launched.
Regressions cover two-tag payloads, selection/removal,
OR tags composed with importance, authoritative matching counts, independent and
combined clearing, every view's status/deadline controls (including projects),
scope transitions, and archived/Trash/Done deadline wording. Mocked UI results
are not native evidence. Native predicates, storage and wire contracts did not
change; Rust suites and native profiling were not repeated for this UI-only
correction. The measurements below belong to the shared-snapshot follow-up,
not a new measurement of these controls. Existing datasets and evidence remain
intact; x64 and manual native acceptance gates remain open.

## Goal-to-implementation review and repairs

The review compared the requirements and observable scenarios with the actual
frontend, native domain/query/storage, migration and backup/restore paths rather
than treating the coverage map or prior test counts as proof of completion.
Twelve new frontend reproductions and two native regressions failed against the
prior implementation before corrections.

| Gap / requirements | Correction and regression evidence |
|---|---|
| Versioned actions could combine an old task/group revision with a newer browse epoch (R16, T15). An unrelated capture also silently refreshed a dirty editor's generation. | Task and group intents retain the epoch/revision/count snapshot they were based on. Independent drafts keep their original base and require explicit review of the new generation; changed or removed group names are shown. Background-replace and capture/rename tests cover this. |
| Native updates accepted a Done-to-open draft with incomplete children without the explicit reopen flag (R08, T08). Reselecting Done after editing the checklist also led to an unusable completion prompt. | Native consent is required regardless of the submitted status; rejection leaves the graph/generation/revision unchanged. The editor consistently asks to reopen; Trash keyboard Save is read-only. |
| Save-and-continue retained its queued navigation after a failed/uncertain write (R15, T14). | The exact write intent remains retryable, but a later success does not unexpectedly navigate away. Both known failure and uncertainty are covered. |
| Receipt settlement could repeatedly request a task removed by a later Replace, retain obsolete query scopes, or describe an old completion as the current task state (R17/R24, T16/T23). | Missing-detail recovery retries reads only. Canonical epoch/revision controls the result message; Replace resets old search/project/tag/filter state. Acknowledgements must match effect kind, entity, operation and epoch. Import results show committed counts and recovery-copy identity. |
| Task choices were offered before group mappings, new-ID name collisions offered invalid Keep local/Use backup choices, and outdated full-graph plans accumulated (R21-R26, T20-T25). | Resolve taxonomy first, then compare tasks; collisions offer explicit reuse/rename. A fresh preview clears approvals and revokes prior plans even on validation failure. Committed receipt replay remains valid. Stale Apply refreshes current data so a fresh preview is usable. |
| A completed row could disappear without a destination announcement or a usable keyboard focus target (R11/R34, T11/T31). | Canonical task state drives the announcement; focus moves to the next remaining row or view heading. Status/lifecycle refresh uses the existing optional combined-read detail, not a second normal snapshot. Row tag names follow native catalogue ordering. |
| Ten native Rust error codes (`NOTES_CONTROL_CHARACTER`, `NAME_TOO_LONG`, `REFERENCE_DUPLICATE`, `ENTITY_NOT_FOUND`, `DATE_EVALUATION_FAILED`, `QUERY_TOO_LONG`, `IMPORT_TOKEN_INVALID`, `IMPORT_RESOLUTION_INVALID`, `IMPORT_UNRESOLVED`, `RECOVERY_COPY_NOT_FOUND`) were absent from the frontend `messages` allowlist, causing known failures to be reclassified as `TRANSPORT_ERROR` (`writeOutcome: "unknown"` on writes). M2 storage/schema errors omitted `details.databasePath`, and diagnostic logs reported all commands as `create_task`/`list_tasks` (R02/R05-R07/R12/R17/R30/R33/R36, T03/T16/T28/T30). | Added every native code to `messages`, attached `databasePath` to M2 storage/schema/migration/recovery errors in `commands.rs` (omitted from diagnostic logs), and logged actual allowlisted command names. |
| `database::configure` did not verify `PRAGMA journal_mode = DELETE`; `backup::publish` ignored `atomic_replace` errors when inspecting the destination, risking false `EXPORT_UNCONFIRMED` or missing `FILE_ACCESS_DENIED`/`FILESYSTEM_UNSUPPORTED` classification (R19/R30, T18/T27). | `configure` verifies DELETE rollback journal mode; `publish` classifies IO errors accurately and inspects the destination only after a successful or genuinely uncertain replacement while preserving the existing destination. |
| Merge **Keep all local task conflicts** dropped earlier explicit task choices, bouncing resolved tasks back as unresolved; post-validation name collisions on an existing group ID hid `Keep local` and offered `Reuse`; raw conflict tokens and non-exact Trash-resurrection copy appeared in the UI (R21-R23, T20-T22). | Preserved prior task resolutions when batch-keeping remaining local conflicts; added `identity_name_collision` preserving the original local group for `Keep local` or unique `Rename`; surfaced human-readable reasons, exact *"This choice will restore a deleted task."*, and differing creation-time/field summaries. |
| Same-view search/filter interrupted an active capture draft with a dirty-navigation dialog; a removed project filter vanished from `<select>` options; Upcoming `bucket()` used `"Today"` and overflowed year-9999 `Next 7 days`; 60-second rollover disrupted active dirty editing or page 2+ pagination; stale `Undo delete` persisted after manual restore; `apply_import` errors/uncertainty used generic draft headings; invalid checklist focus landed on the fieldset instead of the invalid input (R02/R05/R08/R10/R12-R16/R34/R36, T02/T06/T08/T10/T12/T14/T15/T22-T23). | Scoped same-view query changes to guard only dirty editors; added removed-project option and named project summary; aligned Upcoming `"Due today"`, year-9999 clamp and `aria-describedby`; added `visibilitychange` and date-aware rollover; cleared stale Undo after manual restore and announced Undo destination; added S22/S23/restore-committed copy and pending-retry cleanup on import/group cancel; targeted exact `child-<id>` focus with `aria-invalid`/`aria-describedby` and changed-field/Trash conflict summaries. |

The complete frontend suite passed 129 tests across seven files. The full
file-backed Rust suite passed 62 tests, with the standalone profiling test
intentionally not rerun. TypeScript, production frontend build, strict all-target
Clippy, Rust formatting and both sequential optimized native builds passed.
The normal-use executable was not launched. New coverage includes stale and historical
receipt paths, independent draft guards, malformed acknowledgements, complete
error-code preservation, M2 `databasePath` decoration, DELETE journal-mode
verification, IO-classified atomic publication, explicit checklist consent,
import plan revocation, group mapping order, existing-group collision recovery,
Keep-all-local task preservation, fresh preview approval, same-view capture
preservation, year-9999 Upcoming buckets, invalid checklist focus and focus
after a row leaves the view.

The optimized ARM64 acceptance executable also passed a bounded **read-only**
native review against the preserved run-16 dataset. Latest evidence is in
implementation session `files\native-m2-gap-review-2\native-m2-acceptance.json`
(with earlier `files\native-m2-gap-review\native-m2-acceptance.json` preserved).
It confirms the
10,105 canonical summaries, historical deadline/Done-only controls, a real
two-tag query payload, and the Done-checklist reopen prompt followed by Cancel
and explicit draft discard. A real native Save dialog/export then verified the
entire graph hash remains
`c3638c3d32d2ec56e43292517f01afc253c24da0eb8a829c3ba16afc76d1079d`.
The database file itself remained byte-identical before/after:
`8602640c9b311c295e80dc39d16ac0dcd800da748de15015fcbaf325e44787ee`.
No external requests were observed and the inspection listener was closed.
No capture, task save, import or replacement was performed on that dataset.
The newly added native consent and plan-revocation mutation tests use disposable
file-backed fixtures instead.

The bounded harness mode is `--review-gaps <prior JSON>` after the usual
acceptance executable and unused evidence-directory arguments. It requires the
preserved measurement fixture (a live Done task and at least two tags), rejects
a non-acceptance executable, and does not change the existing `--reopen` mode.
Native automation now scopes tag assignment to the editor and button selection
to the active dialog instead of accidentally acting on a hidden browse control.

This review does not claim that automated component tests replace Narrator,
actual OS theme/forced-color behavior, full native keyboard/reflow, or the x64
performance baseline. The shared-snapshot latency samples below were not
remeasured for these correctness changes.

## Acceptance scenario register

| Scenario | Required evidence and current status |
|---|---|
| T01 | Native offline Unicode/duplicate capture and restart passed; inherited single-instance manual gaps remain open |
| T02 | Canonical title/notes, duplicate intent and independent editor draft preservation: frontend and native file-backed coverage; native edit/duplicate flow passed |
| T03 | Validation/write failure/acknowledged-write read failure: frontend regressions plus file-backed native busy/IO/crash tests |
| T04 | Status/composite completion/reopen rules: file-backed tests; native Done/checklist state survives restart |
| T05 | Independent importance and Gregorian boundaries: frontend guards/native domain tests; native high importance and deadline edit passed |
| T06 | Due windows, Upcoming sort and midnight cursor expiration: native tests; actual OS midnight/resume/timezone UI checks remain open |
| T07 | Native create/rename/assignment/removal passed; file-backed normalization, name swaps, convergence and lifecycle-wide removal tests |
| T08 | Frontend reorder/focus and Done-reopen tests; native composite completion passed; file-backed aggregate revision/rules covered |
| T09 | Native archive/Trash preserve notes, completion, groups and checklist |
| T10 | Native Undo preserves archived Done state, then unarchive survives restart; file-backed restore rules covered |
| T11 | Exact native view/filter/count tests; 10,000-task native paging and separate reopen passed; frontend multi-tag counts and contextual status/deadline controls covered |
| T12 | Native literal Unicode/filter tests and submitted-search usable-render measurements; frontend debounce, independent clearing and two-tag composed-filter coverage |
| T13 | Every sort reaches all 1,001 records once in Rust; native 10,000-row paging and final 10,105-record reopen passed |
| T14 | Dirty navigation, IME, pending/uncertain close and safe focus: frontend coverage; complete keyboard native checks open |
| T15 | Revision/epoch conflict and explicit reviewed reapply: frontend and file-backed native coverage |
| T16 | Frontend uncertain/read-failed regressions; native durable replay/restart/termination and unknown manifest tests |
| T17 | Real export includes Archived Done/Trash/checklist records; selected-file replace/export graph equality passed, including relationships/order; separate reopened graph hash matches |
| T18 | Real native Save cancellation passed; file-backed publication failure preserves the existing destination |
| T19 | Strict parser, duplicate keys, graph/depth/byte limits and exact integral decimals/exponents: native tests |
| T20 | Native preview leaves graph/catalog unchanged before explicit choices; failed-preview draft retention covered in frontend |
| T21 | Native merge adds a task, resolves task conflict and preserves absent local tasks; file-backed semantic-equality/replay cases |
| T22 | Native group conflict before task comparison; file-backed explicit reuse/rename/name-swap/convergence cases |
| T23 | Native exact-confirmed 10,000-task replace and receipt lookup passed; frontend empty-confirmation and native empty replace/new-epoch tests |
| T24 | Native pre-replace recovery matches the entire prior graph, including Archived and Trash; file-backed backup/manifest/publication failure tests block import writes |
| T25 | Native immutable selected snapshot and generation-bound plan tests; frontend stale/identity guards |
| T26 | Native subprocess termination leaves the exact old or new graph with reconciled receipts/recovery; IO failure tests |
| T27 | Verified v1 snapshot, preserved rows/metadata, seeded M1 receipts and converted read-only recovery preview; migration failure preserves exact v1 |
| T28 | Frontend truthful blocking/stale states; native unknown/newer/corrupt schema and malformed-row/receipt tests |
| T29 | Bounded worker/lock tests and optimized ARM64 timings below; required x64 performance and full native painting-under-lock checks open |
| T30 | Native authority/contract/config tests, scoped real dialogs, literal hostile capture and no external requests during covered flows |
| T31 | Keyboard/Narrator, true OS themes/forced colors, zoom/reflow: frontend semantics/CSS only; native manual gates open |
| T32 | Documentation/limits/identity/recovery and inherited obligations: docs present; remaining native gates explicit |

## Reproducible validation and isolation

The original integrated Vitest suite passed 78 tests across seven files with
`npm.cmd test -- --reporter=dot --maxWorkers=2`; the production TypeScript/Vite
build also passes. Coverage includes editor/checklist focus return, Ctrl+N/F
draft protection, superseded detail reads, read-only recovery after an
acknowledged write, and correction of a rejected group import resolution.
One close-guard test still emits a React asynchronous `act` warning.
These results are not native acceptance evidence. The full file-backed Rust
suite passed 54 tests, including real subprocess termination during imports,
with one explicitly ignored profile executed separately in release mode.
Strict Clippy and Rust formatting checks pass. The authoritative flat request
examples and named test mappings are in `src-tauri\ipc-contract.json`.

The follow-up ran `src\App.test.tsx`, `src\lib\m2.test.ts`, and
`scripts\native-acceptance.test.mjs`: 53 tests passed. Native `browse_` tests
prove one validated snapshot for page/catalog/off-page detail and fresh external
change detection, including corruption in excluded rows. The existing full-sort,
midnight-cursor and hot-path external-row regressions also passed (four selected
read/cursor tests), as did the typed IPC example test. TypeScript/Vite, strict all-target Clippy and both optimized
native builds passed. The unchanged full suites were not rerun for this focused
follow-up.

Original native run/reopen 11 evidence remains intact. Updated functional,
search/capture/edit evidence is retained in
`files\native-m2-run-15\native-m2-acceptance.json`; its first completion committed,
but the harness incorrectly expected visible button text "Reopen" rather than
"Done" with the accessible "Reopen" label. The corrected
`files\native-m2-run-16\native-m2-acceptance.json` continues only completion
measurement after verifying the exact task, revision, epoch and generation.
It retains the prior measurements' provenance instead of relabelling the
failed full run as a pass. The separate
`files\native-m2-reopen-16\native-m2-acceptance.json` matches all 10,105 canonical
summary records and the full exported task/group/checklist graph SHA-256:
`c3638c3d32d2ec56e43292517f01afc253c24da0eb8a829c3ba16afc76d1079d`.
The original 10,000 fixture records remain exactly unchanged; timed edits and
completion target one newly captured synthetic task.
Earlier failed harness runs and their isolated datasets remain preserved,
not overwritten or relabelled as passes.
Run 11 storage was preserved as `.run-11-verified`, runs 12-14 as explicitly
named failed roots, and the run-15 root was SHA-256 copy-verified before
continuation. Earlier completion automation targeted a hidden list while the
responsive editor was open; a subsequent incomplete Enter-key event did not
activate the control. The corrected harness closes the clean editor, verifies
control hit-testing, uses trusted pointer input, and checks canonical Done
state and the accessible Reopen label. These were harness defects, not app
performance optimizations.
One early dialog automation failure saved its synthetic export to the native
dialog's default Documents directory. The exact SHA-256-matched file was moved
into run-6 evidence; later successful runs select isolated output paths.
The normal-use optimized executable also builds successfully and was not
launched against the user's live dataset.

Measurements used Windows 11 ARM64, Cobalt 100 and 63.99 GiB RAM, with an
8,428,278-byte synthetic 10,000-task fixture, two tags and two checklist items
per task. Query/search/capture p95 use 100 samples after five warm-ups.
Runs 15/16 followed the combined-read correction and both optimized builds,
without concurrent builds/tests. Run 11 used the earlier native validation
optimization. Runs 9 and 10 also passed functionally; run 9 overlapped
compilation.

| Observed operation | ARM64 result |
|---|---|
| 10,000-task import (run 15) | 1,061.0 ms |
| 10,000-task export, including native dialog automation (run 15) | 3,943.3 ms |
| Standalone query IPC p95 (run 15) | 223.2 ms |
| Submitted search input to usable canonical render p95 (run 15) | 272.0 ms |
| Capture input to usable canonical render p95 (run 15) | 289.7 ms |
| Edit/save input to usable canonical render p95 (run 15) | 289.8 ms |
| Complete input to usable canonical render p95 (run 16) | 285.1 ms |

Each render measurement starts at trusted pointerdown before the normal React
action and ends after matching committed epoch/generation, canonical page and
(for edits) editor revision/content, enabled controls and two animation frames.
Title/draft preparation and between-sample reopen actions are outside the
interval. Submitted search requires a post-intent response and is distinct from
the 150 ms input debounce. Every operation has 100 saved raw samples after five
warmups; completion continuation uses five fresh warmups.
Native debugger pause/resume, callback observation, CDP/30 ms DOM polling and
animation-frame overhead are included, not subtracted. Completion uses the
visible task list with no open editor; edit includes canonical editor refresh.
The timed completion target has no checklist children; composite checklist
completion is covered functionally, not by these 100 latency samples.
The retained preliminary runs measured capture p95 from 273.1 to 304.4 ms,
so a single final sub-300-ms sample does not establish reproducible baseline
acceptance. Original run 11 measured search at 324.0 ms and capture from native
invoke (a different, later origin) at 333.5 ms. **R37/T29 remain unpassed.**
No x64 timing, manual accessibility result or true OS theme result is inferred.

`browse_tasks` now returns the page, catalog and optionally requested detail
from one authoritative, fully validated SQLite read snapshot. Refresh no
longer serially loads the graph for separate query/catalog calls; acknowledged
editor writes reuse the same response rather than loading detail again.
Optional detail can be outside the current page and is requested only when
settling an open editor requires it. There is no persistent snapshot cache.
Schema/row/graph validation, external-change detection, cursor guards, mutation
receipts and durable write behavior remain intact. The adapter validates
matching epoch/generation and exactly the requested detail ID. Existing
standalone query/catalog/detail commands remain available. The nested request
and combined response are documented in `src-tauri\ipc-contract.json`.

The bounded native investigation found repeated editable-graph clones during
stored-task validation. Borrowed checks remove those clones without caching,
skipping rows or weakening validation, external-change detection or durability.
The separately executed optimized Rust profile used 30 samples after five
warm-ups; its reproducible fixture and results are in `src-tauri\ipc-contract.json`.
Native-only p95 changed from 37.2 to 27.7 ms for graph validation, 132.9 to
118.9 ms for query, 147.5 to 132.6 ms for search, and 234.7 to 203.5 ms for
capture. These are not packaged render measurements or x64 acceptance.

Use the per-shell approved toolchain PATH from the README. Commands:

```powershell
npm.cmd test
npm.cmd run build
npm.cmd run test:rust
cargo fmt --manifest-path src-tauri\Cargo.toml --check
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings
npm.cmd run native:m2-test-build
node scripts\native-m2-acceptance.mjs src-tauri\target\acceptance-m2\release\cue.exe C:\CueEvidence\m2-run-1
```

The native harness verifies Windows product `Cue (Acceptance M2)` before
filesystem preparation or launch, uses identity `local.cue.desktop.acceptance.m2`,
refuses an existing root for a fresh run, refuses existing evidence output, and
requires an explicit prior evidence file for a reopen run. Its
`--resume-measurement` option accepts only preserved failed evidence with 100
capture/edit/search samples and a committed first completion; it verifies the
exact synthetic task and database identity/revision before continuing normal
UI completion actions. It enables loopback
inspection only for its child process, blocks external HTTP(S) during covered
interactions, uses PID-specific native closing, and stops the child on failure.
Native file paths are selected through actual Open/Save dialogs, not a generic
path command. Dialog automation verifies the owned process and selects unique
Win32 filename/button controls; it does not send system-wide keystrokes.
Asynchronous automation keeps CDP's IPC interception responsive. Native callback
observation uses the mutable callback registry and debugger entry observation,
not replacement of Tauri's read-only invoke function. The 10,000-task fixture is
wholly synthetic.

The old normal-use and M1 acceptance databases/evidence are not test inputs.
Never delete them to make a fresh run pass. Build output for M2 acceptance is
also separate from normal-use and M1 acceptance targets.

## Open inherited and M2 manual gates

- Windows x64 performance on the required CPU/RAM/storage baseline; ARM64
  timings cannot satisfy that gate.
- Full native Narrator and keyboard traversal of browse/editor/groups/import,
  modal focus return, no lost focus during async refresh or checklist reorder.
- Actual OS light/dark/high-contrast and reduced-motion changes; screenshots
  with WebView emulation are not evidence of system integration.
- 200% text zoom, minimum native window, genuine 320-CSS-pixel reflow.
- Actual midnight/resume/timezone UI refresh and native painting/responsiveness
  while storage is locked.
- Native minimized-window restore/focus and concurrent normal/dev identity
  behavior inherited from [M1 acceptance](milestone-1-acceptance.md).
- Installer/signing/distribution are explicitly outside M2, not passed gates.

No unavailable hardware/manual check justifies dropping implementable native
behavior or claiming acceptance. Build/test successes and these limitations
must be reported separately.
