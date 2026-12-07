# Cue - Milestone 3 implementation and acceptance

**7 December 2026 | Implementation integrated | Milestone acceptance incomplete**

M3 extends the existing Tauri/React/Rust/SQLite application with deliberate
plans, focus, optional effort/capacity, advisory WIP, Waiting/follow-ups,
Someday and daily/weekly reviews. Schema v3, portable backup v2 and explicit
v1 compatibility are implemented. The user-selected full-day budget,
started-Waiting WIP and seven-day stale default are retained.

The optimized ARM64 acceptance executable passed the covered native workflows,
real Windows file-dialog restore/export and full-graph restart. This is not
the required x64 baseline or a complete native accessibility/performance pass.
Two independent review passes found and closed the gaps recorded below; the
covered native workflows were re-run on the final binary.
The [requirements](milestone-3-requirements.md) remain the acceptance contract;
this register distinguishes implementation, automated coverage and actual
native observations instead of treating them as interchangeable.

## Delivered implementation

| Area | Source and behavior |
|---|---|
| Planning (P) | [planning.rs](../src-tauri/src/planning.rs), [Planning.tsx](../src/components/Planning.tsx): virtual empty plans, complete ordered vectors, atomic cross-date moves, focus, native read-only draft preview, whole-day capacity and advisory global WIP. Display pagination never truncates the saved vector. |
| Work modes (W) | [model.rs](../src-tauri/src/model.rs), [domain.rs](../src-tauri/src/domain.rs), [query.rs](../src-tauri/src/query.rs), [TaskEditor.tsx](../src/components/TaskEditor.tsx): independent status/mode/deadline/plan/follow-up, explicit stop/unplan consent, progress rules, lifecycle reservations, exact views/counts and filters. |
| Reviews (R) | [review.rs](../src-tauri/src/review.rs), [Review.tsx](../src/components/Review.tsx): daily/weekly categories, stale and project-next-action reasons, individually committed actions/checkpoints, resume/restart, changed-candidate signatures and deduplicated finish counts. |
| Settings/UI (U) | [PlanningSettings.tsx](../src/components/PlanningSettings.tsx), [App.tsx](../src/App.tsx), [m3.ts](../src/lib/m3.ts), [m2.ts](../src/lib/m2.ts), [styles.css](../src/styles.css): strict adapters, independent drafts, explicit save/cancel, global mutation/outcome guard, navigation and responsive styles. |
| Storage/authority (S) | [database.rs](../src-tauri/src/database.rs), [storage.rs](../src-tauri/src/storage.rs), [commands.rs](../src-tauri/src/commands.rs), [legacy.rs](../src-tauri/src/legacy.rs): exact-schema migration, verified recovery, byte-exact old receipts, epoch/generation/revision guards and serialized blocking workers behind main-window IPC. |
| Portability (B) | [backup.rs](../src-tauri/src/backup.rs), [portability.rs](../src-tauri/src/portability.rs), [Backup.tsx](../src/components/Backup.tsx): full v2 export/restore, format-aware v1 Merge/Replace, task/plan/settings/assignment conflicts, mandatory recovery and unchanged historical import acknowledgement shape. |
| Native harness (H) | [native-m3-acceptance.mjs](../scripts/native-m3-acceptance.mjs), [native-windows.mjs](../scripts/native-windows.mjs), [frozen M2 schema](../scripts/fixtures/schema-v2.sql): verified isolated executable/profile, real migration/UI/dialogs, complete scale fixture and separate reopen. |
| Design/contracts (D) | [requirements](milestone-3-requirements.md), [design](milestone-3-design.md), [screen reference](milestone-3-preview.html), [backup schema](cue-backup-v2.schema.json), [IPC contract v3](../src-tauri/ipc-contract.json), [backup guide](backup-format.md), [README](../README.md). The reference remains fictional, not native evidence. |

`preview_day_plan` shares native plan validation/arithmetic with Save and
never writes. `get_review` includes its anchor-date planning summary from
the same snapshot, not an independently read generation. Import planning
effects are in the immutable preview and canonical post-commit reads;
existing durable import receipts are not rewritten to add fields.

## Reproducible validation

Commands ran in this worktree using the existing approved Node 26.14.0/npm
11.21.3, Rust/Cargo 1.100.1 MSVC and WebView2 toolchain. Missing locked npm
dependencies were restored with `npm.cmd ci --no-audit --no-fund`. No system
prerequisite, persistent PATH, normal-use dataset or old acceptance dataset
was changed for testing.

| Check | Observed result |
|---|---|
| `npm.cmd test -- --reporter=dot --maxWorkers=2` | 12 files, 184 tests passed, including the IPC-example regression and the first- and second-review UI/adapter regressions (invalid raw estimate text/dirty guard, v1 Someday+In progress merge preview & conflict actions, clean-planner auto-reload, unavailable focus guard, review follow-up validation, Data management `aria-current`, review-embedded planner saving against the candidate's current revision/signature including paging and changed-review branches, dialog/planner/review focus return and announcements including a busy planner and a row crossing the display window, title-and-difference plan conflicts in Planner and Backup, settings `aria-invalid`/`aria-describedby`, and `planDifferences`/`focus.ts` units). One React `act` warning appeared in the existing close-guard test; no failed test. |
| `npm.cmd test -- scripts\native-acceptance.test.mjs scripts\build-acceptance.test.mjs --reporter=dot --maxWorkers=2` | 24 passed after making the default build M3 and refusing the historical M2 build identity. Included in the full-suite total, not 24 extra tests. |
| `npm.cmd run typecheck`; `npm.cmd run build` | Passed after all review fixes; production build also ran inside both native builds. |
| `cargo test --manifest-path src-tauri\Cargo.toml` | 82 passed, 2 explicitly ignored standalone optimized profiling tests; no failures. Includes file-backed migration, atomicity, subprocess crash, review ordering, Someday+Done status preservation, historical follow-up scoping, v2 merge accounting, extreme-timestamp `progress_age` clamping and plan-conflict `titles` cases. |
| `cargo test --release --lib profile_m3_hot_paths_at_10k -- --ignored --nocapture` | Supplemental ARM64 profile of the planner/review hot paths at 10,000 tasks (see Review passes). Not an acceptance threshold. |
| `cargo fmt --manifest-path src-tauri\Cargo.toml --check` | Passed. |
| `cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings` | Passed with zero warnings. |
| Structural v2 validation | Run-4 final/reopened 10,000-task exports passed AJV draft-2020-12 validation with `ajv-formats` using temporary `npm exec` tooling; project dependencies were unchanged. Native graph validation remains authoritative beyond structural schema checks. |
| `npm.cmd run native:m3-test-build` | Optimized, bundled, isolated M3 executable rebuilt after the second review's fixes (SHA-256 in Native evidence). |
| `npm.cmd run native:build` | Optimized normal-use executable rebuilt after the second review's fixes, product `Cue`; **not launched**. No normal-use migration was performed. |

The normal-use executable is `src-tauri\target\release\cue.exe`. Close an
older same-identity Cue before deliberately launching it; otherwise the
existing single instance remains authoritative. See the README for upgrade
and complete-directory recovery precautions. There is no installer/signing
or public-distribution claim.

### Test sources

Focused UI/adapter cases are in [M3.test.tsx](../src/components/M3.test.tsx),
[m3.test.ts](../src/lib/m3.test.ts), [PlanView.test.ts](../src/components/PlanView.test.ts),
[focus.test.ts](../src/lib/focus.test.ts) and the extended App/Backup/M2 adapter tests.
They cover full-vector saving, move/activation staging, unknown capacity,
independent attention, invalid settings, frozen drafts, honest review finish,
focus return and announcements, and readable plan conflicts.

The [M3 file-backed suite](../src-tauri/src/m3_tests.rs) includes:

| Family | Representative test names |
|---|---|
| Plans/capacity/paging | `virtual_plan_empty_save_noop_retry_and_restart_keep_exact_identity`; `capacity_sections_wip_and_filters_use_whole_snapshot_not_loaded_rows`; `moves_require_complete_guarded_vectors_and_commit_once_or_not_at_all`; `complete_1001_entry_plan_and_queries_page_without_omitting_hidden_reservations` |
| Modes/lifecycle/bounds | `waiting_and_someday_consequences_are_independent_and_atomic`; `archived_and_trash_reservations_survive_lifecycle_until_explicitly_removed`; `new_field_bounds_and_strict_requests_reject_without_partial_writes` |
| Reviews | `stale_boundaries_review_keep_changed_marks_and_finish_counts_are_durable`; `review_action_and_checkpoint_roll_back_together_and_strict_defer_decodes`; `missing_project_actions_cover_empty_completed_waiting_someday_and_archived`; `review_candidate_order_puts_dated_before_undated_and_preserves_plan_positions_and_project_names`; `progress_age_clamps_extreme_portable_timestamps_without_panicking` |
| Portability | `portable_v2_roundtrip_and_v1_merge_presence_preserve_m3_content`; `merge_resolves_date_plans_cross_date_assignments_settings_and_someday_explicitly`; `plan_conflicts_carry_titles_for_tasks_known_locally_or_only_in_the_backup`; `invalid_portable_graph_keys_assignments_and_modes_fail_the_entire_file`; `someday_done_and_historical_followups_and_v2_merge_accounting_are_exact` |
| Upgrade/crash safety | `v2_migration_preserves_high_water_epoch_and_byte_exact_legacy_receipts`; `plan_and_migration_crashes_leave_original_or_complete_committed_graphs` |

Inherited [backup tests](../src-tauri/src/backup/tests.rs) and
[storage tests](../src-tauri/src/storage/tests.rs) still cover strict parsing,
exact integer forms, v1 migration, recovery/publication failures, lock/disk
errors, cursor invalidation, old receipt replay and commit/crash boundaries.
Passing a file-backed storage failure test is not evidence that the packaged
window continued painting under the same failure.

## Review passes and gaps closed

Independent read-only reviews were run after the first implementation (a
backend and a frontend review), and the first pass was committed separately as
`6bcba0d`. A third pair of read-only reviews then went over the second pass's
own staged diff; the backend review found no defects, and the frontend review's
findings (below) were fixed. Each finding was confirmed in source before a fix,
and every behavioral fix below has a regression test. The stale-candidate,
dialog focus-return, retry and display-window tests were mutation-checked
(each fails when its fix is reverted).

### Second pass: defects fixed

| Gap | Fix |
|---|---|
| **Stale review candidate.** A planner opened from a review candidate saved against the revision/signature captured when it opened. Review stays mounted while the planner or editor is open, so an estimate edit produced a spurious rejection. | **Save plan** now re-reads the review page (following cursors) at the planner's own epoch/generation and acknowledges the candidate's current revision/signature in the same single mutation. A vanished candidate, finished/advanced run or generation change saves nothing and keeps the draft with a specific message. |
| **Focus loss.** Confirmation dialogs returned focus to the capture field; reorder/remove/add dropped focus silently (including a row moved past the 100-row display window); review actions and view changes left focus on `body`; a window-focus refresh or a busy planner that briefly disabled the focused or invoking control left focus on `body`. | Dialogs return focus to their invoker (page heading fallback). If the invoker is briefly disabled, focus is returned once it is usable again, for at most ten seconds and only while nothing else has focus (pointer/keyboard input cancels). Planner row actions keep focus on the acted row, widen the display window when a row crosses it, and announce position/count; a review action announces the remaining count and focuses the next candidate; view changes focus the heading. |
| **Unreadable conflicts.** Plan conflicts in the Planner and Backup showed raw JSON and UUIDs. | Both show task titles, capacity and added/removed/focus/order differences. The v2 preview's `PlanningConflict.plan` gained `titles` (task id to title for either vector); settings and assignment conflicts are plain sentences. |
| **Planner recovery and semantics.** Silent date/capacity validation, no way to retry a failed picker, an unfocusable disabled "Already chosen" button, ambiguous row button names, raw UTC review timestamps, and a hover-filter rule that out-ranked the danger button's. | Inline `role=alert` validation with `aria-invalid`/`aria-describedby` (planner and settings), "Retry picker", a focusable `aria-disabled` "Already chosen" that cannot add a duplicate, titled and positioned row button names, `role=group` toggles, local-time timestamps, "Close planner" for a clean draft, and the danger hover rule ordered last. |
| **Performance at 10,000 tasks.** Review and planner paths cloned and sorted every candidate for each action and scanned the task list per plan entry. | Review keeps lightweight borrowed entries, materializes only the selected step/page, hashes only the acted entity, and shares one plan index; planning and import merge use hash lookups. Behavior is unchanged and covered by the existing suites. |

### Second pass: supplemental performance (ARM64, release)

Measured with the ignored `profile_m3_hot_paths_at_10k` test: 10,000 tasks, 100
plans of 10 entries each, median / p95 over repeated calls. The fixture is
lighter than the native acceptance fixture (no notes, subtasks or tags), so
absolute numbers are smaller than the native IPC timings below.

| Operation | Before (ms) | After (ms) |
|---|---|---|
| Preview a day-plan move | 76.5 / 78.3 | 40.1 / 40.7 |
| Save a day-plan move | 89.9 / 99.3 | 82.4 / 87.7 |
| Read a review step | 120.3 / 121.5 | 57.2 / 58.7 |
| Review action (Keep) | 206.0 / 211.4 | 110.6 / 113.6 |
| Read a day plan | 29.4 | 30.7 (unchanged within noise) |
| Planning overview (Ready) | 29.4 | 30.0 (unchanged within noise) |

These are engine-only costs, not trusted-input-to-usable-render and not the
x64 baseline.

### Known and deliberately unchanged

- Today rows stay read-only. The design (U01) does not require row actions; the
  interactive prototype's inline buttons are illustrative.
- The design asks for one concise live announcement on acknowledgement, but a
  completed mutation can be announced twice: the shared "Change saved on this
  device." region and a local status such as "Plan saved for ...". Silencing
  the shared one per command would also silence review actions started from
  the task editor, which have no local status, so the policy change should be
  made together with the still-open Narrator pass rather than guessed.
- v2 Merge/Replace compare tasks with quadratic id scans, and a review action
  rewrites that run's marks. Both are bounded and correct; the import cost is an
  estimate (about 1.5-2.5 s at 10,000 tasks, not measured) well inside the 15-second gate.
- Two smaller reviewer notes were not changed: the bottom review-step navigation
  and Ctrl+F behavior on the finish step.
- Choosing Cancel in the milliseconds between **Save plan** and its review
  re-read does not stop that already-requested save; the draft was saved by
  explicit intent and the outcome is announced.

## Requirements coverage

Area letters refer to the implementation table. **A** means automated
evidence; **N** means selected real native observations; **partial** identifies
remaining acceptance work. These are coverage references, not an assertion
that every combination in a requirement was manually exercised.

| Requirement | Implementation | Evidence/status |
|---|---|---|
| M3-R01 | P/W/R/B/S: offline manual loop | A, N: bundled workflows; no observed external requests. |
| M3-R02 | W/U/S/B: inherited M2 foundation | A, N: capture/editor/lifecycle/import and historical replay. |
| M3-R03 | W/P: independent date fields | A, N: distinct deadline/plan/follow-up and atomic moves. |
| M3-R04 | P/U: staged complete plans | A, N: save/cancel/restart and 1,001-entry real UI save. |
| M3-R05 | P/S: guarded multi-date transaction | A, N: moves; storage failure/crash cases. |
| M3-R06 | P/W: explicit Carryovers | A, N: no implicit rollover or new Today assignment. |
| M3-R07 | P/W/U: attention separate from selections | A, N: due/follow-up sections do not create reservations. |
| M3-R08 | P/U: focus target and reorder controls | A, N; full native keyboard journey remains partial. |
| M3-R09 | W/P/U: nullable bounded effort | A, N: unknown is not zero. |
| M3-R10 | P/W: retained full-day reservations | A, N: completed/unavailable effort still counts. |
| M3-R11 | P/U: unknown and overbooked summaries | A, N: separate warnings, no false exact free capacity. |
| M3-R12 | W/P: global advisory WIP | A, N: started Waiting included independently of page/filter. |
| M3-R13 | W/U: required blocker and explicit mode changes | A, N: native Waiting editor and mode transitions. |
| M3-R14 | W/P: follow-up predicates/order | A, N; real midnight/resume remains partial. |
| M3-R15 | W/P/U: Someday activation/defer consent | A, N: rejected missing consent; explicit composite planning. |
| M3-R16 | W/P: lifecycle preserves/removes reservations explicitly | A, N: archive/Trash/restore/unplan. |
| M3-R17 | P/U: disjoint Today sections | A, N: whole-plan summaries and unavailable reservations. |
| M3-R18 | W: exact view/count predicates | A, N: Waiting/Someday, lifecycle pagination and deadlines. |
| M3-R19 | W/P/R: snapshot-derived totals and stable pages | A, N: 10,000 tasks and off-page plan preservation. |
| M3-R20 | R/P/U: daily review and guarded planning | A; full native daily journey remains partial. |
| M3-R21 | R/U: weekly category workflow | A, N: weekly queues, Keep, next actions and navigation. |
| M3-R22 | R/W/U: configurable seven-day calendar staleness | A, N: fixed boundary logic/native reason; OS clock cases partial. |
| M3-R23 | W/R: explicit progress/review rules | A, N: Keep does not fake progress. |
| M3-R24 | R/W: missing project next actions | A, N: empty/completed/waiting/Someday cases. |
| M3-R25 | R/W/P: typed ordinary actions plus checkpoint | A; selected N, not every native review action path. |
| M3-R26 | R/S/U: durable resume/signatures/finish | A, N: checkpoint restart; finish consent in UI tests. |
| M3-R27 | P/U/B: versioned planning settings | A, N: explicit native save and portable settings conflict. |
| M3-R28 | W/P/R/U: date-only refresh and draft retention | A; actual OS rollover/DST/timezone/resume partial. |
| M3-R29 | S/B: exact v1/v2 to v3 upgrade | A, N: frozen v2 migration and verified original snapshot. |
| M3-R30 | S/P/R: composite mutation/receipt transaction | A, N: atomic plan/mode operations; crash tests. |
| M3-R31 | S/U: epoch/generation/entity guards | A: stale/no-op/reapply and inherited authority cases. |
| M3-R32 | S/B/U: exact-intent and original acknowledgements | A, N: byte-exact legacy replay after Replace without resurrection. |
| M3-R33 | B: full v2 graph including plans/settings | A, N: complete export/replace/export and restart hashes. |
| M3-R34 | B: presence-aware v1 semantics | A, N: v1 Merge; v1 Replace/reset covered file-backed. |
| M3-R35 | B/U: reviewed multi-layer conflicts | A, N: real task/date-plan/settings/assignment conflict UI. |
| M3-R36 | B/S/U: exact Replace/new epoch/checkpoint reset | A, N: native whole-graph Replace; empty/reset cases automated. |
| M3-R37 | B/S: mandatory verified recovery | A, N: migration/pre-import snapshots; injected failures automated. |
| M3-R38 | U: explicit draft/outcome/conflict states | A; exhaustive S01-S18 native matrix remains partial. |
| M3-R39 | U: independent drafts and global guard | A, N: planner/editor/settings; full IME/focus journey partial. |
| M3-R40 | U: keyboard/semantic/responsive styling | Partial: jsdom focus-return/announcement/`aria-invalid` tests and WebView reflow/theme smoke, not manual Windows acceptance. |
| M3-R41 | S/U: scoped IPC/CSP/literal text/allowlisted logs | A, N: configuration/authority checks and network observations. |
| M3-R42 | S/P/R/U: bounded complete reads/async work | Partial: supplemental ARM64 timings only; x64/render gate open. |
| M3-R43 | H: verified M3 identity and fail-closed preparation | A, N: old roots not test inputs; failed fixtures preserved. |
| M3-R44 | D/H: actual evidence and limits | This register and preserved M1/M2 evidence. |
| M3-R45 | W/S/B/U: strict whole-request/graph validation | A: boundary/parser/contract tests; corrected sample DTOs. |
| M3-R46 | R: current candidate signatures | A: changed marks reappear; action/checkpoint rollback. |
| M3-R47 | S: bounded blocking worker storage/IO | A; packaged painting under deliberate lock/disk faults partial. |
| M3-R48 | All areas | Features and contracts delivered; acceptance remains explicitly gated. |

## Scenario evidence index

Refer to the original T01-T36 text for the complete pass condition. A row
records the evidence actually available, not an unperformed manual pass.

| Scenario | Evidence and remaining limit |
|---|---|
| T01 | Native capture/edit/plan, close/reopen and full graph identity; inherited M2 regressions. |
| T02 | Native independent dates/moves; frontend Gregorian and field normalization tests. |
| T03 | Plan no-op/retry/restart and draft-only UI tests; native plan Save and complete large-vector Save. |
| T04 | Guarded move storage tests, before/after-commit crash tests and real native source/target movement. |
| T05 | Mixed plan sections, carryovers, independent attention and no-auto-selection tests/native checks. |
| T06 | Whole-day completed/unfinished/unknown capacity, optional/zero bounds and advisory focus tests/native checks. |
| T07 | Blocker validation and Waiting semantics; native editor/follow-up/resolve checks. |
| T08 | Global full-snapshot WIP tests/native checks, including started Waiting. |
| T09 | Atomic Someday stop/unplan/clear/activate tests and native consent rejection/explicit activation. |
| T10 | Retained lifecycle reservations and explicit unplan; checklist consent inherited tests; native lifecycle flow. |
| T11 | Snapshot/view/filter tests and native complete lifecycle pagination, not a separately enumerated native Cartesian matrix. |
| T12 | 101-entry UI and 1,001-entry storage cases, inherited sort/cursor tests, native 10,000-task pagination and 1,001-entry save. |
| T13 | **Partial:** shared review/planner guards and explicit finish UI coverage; full native daily-review journey not separately executed. |
| T14 | Weekly category/action/checkpoint storage tests, native weekly navigation/Keep and restart. Not every action has a full native UI journey. |
| T15 | Fixed seven-day/off boundaries and progress/Keep tests; native stale/Keep check. |
| T16 | File-backed empty/completed/Waiting/Someday/archived project cases and native missing-next-action review. |
| T17 | New field/consent/strict-request bounds plus inherited Unicode/date/counter tests; no partial writes on rejection. |
| T18 | **Partial:** deterministic Gregorian/cursor/stale logic tested; actual OS midnight/DST/timezone/resume/backward-clock journeys not executed. |
| T19 | Changed-candidate/finish-count and independent-draft tests; native review checkpoint survives restart. |
| T20 | Guarded plan/task/settings/review/generation tests and inherited epoch-after-Replace tests; no force overwrite. |
| T21 | File-backed/crash/receipt and frontend uncertain-outcome regressions; native replay after Replace preserves the current graph. |
| T22 | Frozen v2 native upgrade/recovery; v1/v2 file-backed upgrade, rollback and subprocess migration boundaries. No new packaged fault-injection API. |
| T23 | Byte-exact receipt/high-water tests; native old decoder replay and separate v3 reopen; malformed schema/control tests. |
| T24 | Full native v2 10,000-task roundtrip and graph equality; file-backed null estimates/empty plans/modes/lifecycle cases. |
| T25 | Real v1 Merge retains M3-only data; file-backed v1 Replace resets plans/settings/reviews. Native v1 Replace warning journey not separately executed. |
| T26 | File-backed plan/assignment/settings conflicts and real Windows import UI resolution. |
| T27 | File-backed Someday/assignment/settings/empty/reset cases; native v2 Replace and cross-date conflict resolution. |
| T28 | Strict parser/graph/publication/recovery failure tests; native Save cancellation and mandatory recovery. Packaged disk failure not injected. |
| T29 | **Partial:** shared mutation/outcome/draft tests plus frozen planner and native happy paths; no exhaustive S01-S18 packaged pass. |
| T30 | **Partial:** 320-CSS-pixel WebView reflow and emulated light/dark screenshots; actual Narrator/IME/OS settings/zoom/minimum-window pass remains open. |
| T31 | **Open:** only the explicitly supplemental ARM64 measurements below exist; required x64 trusted-input/render samples are absent. |
| T32 | Main-window/strict DTO/CSP/diagnostic tests; native covered flows observed no external requests. Not a general security audit. |
| T33 | Verified separate M3 product/root/port and fresh-run/reopen guards; old datasets not test inputs; failed profiles retained. |
| T34 | **Partial:** bounded storage lock/disk/crash tests and successful native long operations; no instrumented packaged paint/100-ms-feedback fault test. |
| T35 | Complete design/prototype screen/state catalogue and implemented routes; prototype remains labelled fictional. Native screen smoke does not certify every transition. |
| T36 | This R01-R48/T01-T36 index, current schema/format/commands, upgrade instructions and explicit exclusions/open gates. |

## Native evidence and provenance

All native fixtures were synthetic. The fixed acceptance identity is
`local.cue.desktop.acceptance.m3`, product **Cue (Acceptance M3)**.
Executable metadata is checked before preparing the profile, then the
actual window/database identity is verified before test mutations.
Fresh execution refuses an existing root or evidence directory.

Evidence is preserved outside Git under this implementation session:

```text
%USERPROFILE%\.copilot\session-state\5adde3af-893c-4cf3-9887-e43749cb40a2\files\
  native-m3-run-7\native-m3-acceptance.json     (fresh run on the final binary)
  native-m3-reopen-10\native-m3-acceptance.json (final binary reopening run 7's profile)
  native-m3-reopen-9\native-m3-acceptance.json  (final binary reopening run 6's preserved profile)
  native-m3-run-6\native-m3-acceptance.json     (earlier second-pass binary; profile preserved in native-m3-run-6\preserved-profile)
  native-m3-reopen-8\native-m3-acceptance.json  (that binary reopening run 6's profile)
  native-m3-reopen-7\native-m3-acceptance.json  (that binary reopening run 5's preserved profile)
  native-m3-run-5\native-m3-acceptance.json     (first-pass run; profile preserved in native-m3-run-5\preserved-profile)
  native-m3-reopen-6\native-m3-acceptance.json
  native-m3-reopen-5\native-m3-acceptance.json  (earlier rebuilt exe reopening preserved run-4)
  native-m3-run-4\native-m3-acceptance.json     (earlier baseline run + preserved profile)
```

| Property | Recorded value |
|---|---|
| Platform | Windows `10.0.26200`, executable/host ARM64, Cobalt 100, approximately 64 GiB RAM. `baselineMatchesX64=false`. |
| Build | Optimized bundled `src-tauri\target\acceptance-m3\release\cue.exe`; no Vite server required. |
| Executable SHA-256 | `da6701d98a1a62ebce003422f4c744a5bff5233ed1b3cf17246c6f6093128996` (run 7 / reopens 9-10, built from the final source). Earlier: run 6 / reopens 7-8 `35c86da258b4df7451955e8a624e047c6598c6e9405796aacb1f89ecafbe6283`; run 5 / reopens 5-6 `362b64f7aa60b9bf8e20e32084b54dbd45458981cf50eba45a0de943e6dcffc5`; run 4 `69f3b9a6dc1754409d66c6069c755f1b4b6711019ee4585f801ea2992f8264c6`. |
| Fixture | 10,000 tasks, 100 plans, mixed modes/lifecycle, bounded notes, two tags/checklist children per task; 11,113,565 serialized bytes. |
| Large plan | 1,001 reservations; the real UI displayed the first 100 and saved budget 301 without losing any off-page assignment/focus/order. |
| Final portable graph SHA-256 | `1ea5b3b02f24074d7aeaa33028111ef3c094384f987a41601858520124fef20e` (run 7 / reopen 10). Reopen 9 with the final binary independently verified run 6's preserved graph `8b5645cb02df1bc180845d9cb74fa2931bc096b3e130346fe518ae79c9e25274`; reopen 7 verified run 5's `a0845a2ec035d2289468fe6205874367003c094681898276f78f62a0f376da33`; reopen 5 verified run 4's `5e81520d24ee287dd4ef7717b597d2bafead60b222bae6c7a4e0e0c8b8bdc985`. Hashes differ between runs because each run generates its own identifiers/timestamps. |
| Separate reopen | Same 10,000-task complete graph hash. This is canonical portable `data` equality, not a claim that database bytes never change. |
| Review restart | Earlier in each fresh run, the acknowledged weekly checkpoint and full portable graph survived a clean native restart. Later Replace intentionally cleared local review runs, so the final checkpoint field is null. |
| Isolation/cleanup | Only the owned M3 profile was used. Port 9433 was loopback/process-local, apps closed afterward, and no listener or Cue process remained. Normal-use/M1/M2 profiles were not opened as test inputs. |

Run 7 (and prior runs 4-6) records successful migration/content/order/high-water/receipt checks;
full-day capacity/unknown estimates/WIP; moves/carryovers/date independence;
lifecycle reservations; Someday consent; weekly next actions/staleness; native
planner/settings/Waiting/review controls; restart; v1 Merge preservation;
v2 conflict UI; native Save cancellation; complete scale restore/pagination;
large-plan UI save; and old receipt replay after Replace without resurrecting
a removed task.

The frozen v2 SQL fixture was independently matched to all ten original M2
schema objects from base `d751337201510a30a89443952bb5d59e5baf714a`.
Legacy receipt JSON deliberately includes noncanonical whitespace so
byte-preservation checks detect accidental reserialization.

Run-4 files include `legacy-before.sqlite3`, before/after restart/merge JSON,
`10000-task-fixture.cue.json`, `10000-task-roundtrip.cue.json`,
`final-state.cue.json`, and real WebView screenshots `today-light.png`,
`today-dark.png`, `today-320.png`, `waiting.png`, `weekly-review.png`,
`import-assignment-conflict.png` and `large-plan.png`. Separate reopen writes
its own export/evidence rather than replacing run 4.

### Failed attempts remain visible

Runs 1-3 did not pass and were not relabelled. Their evidence and complete
profiles remain under each `native-m3-run-N\preserved-profile`:

| Attempt | Harness defect and correction |
|---|---|
| 1 | Waited for `aria-busy=false` before Today had loaded its actual summary. Now requires the canonical planning summary as well. |
| 2 | Searched only Task views for Weekly review, which belongs to Data management. Now searches both sidebar navigation groups. |
| 3 | Reused a closed inspection HTTP socket after restart and attempted a screenshot through an obsolete CDP session. Now closes/reconnects explicitly, bounds startup socket retries and rejects closed sessions immediately. |

No application change was needed for those harness assumptions. The passing
run still records expected `WORK_MODE_CONFIRMATION_REQUIRED` rejection and
a stale read-only `preview_day_plan` (`CATALOG_CHANGED`) diagnostic after a
generation change. Neither was a partial committed mutation.

### Supplemental timings, not the acceptance baseline

| Measurement | Run 5 | Run 6 | Run 7 (final binary) |
|---|---|---|---|
| Replace 10,000 tasks, including recovery verification/replay/receipt reads | 2,583.54 ms | 2,575.64 ms | 2,530.65 ms |
| Export 10,000 tasks, including real Save dialog automation | 2,808.73 ms | 3,255.79 ms | 2,779.65 ms |
| Planning overview IPC at 10,000 tasks/1,001 reservations, p95 | 119.10 ms | 123.91 ms | 114.38 ms |

Run-to-run differences of this size are within harness/OS noise (the export figure
includes automating the real Windows Save dialog); no improvement or regression
is claimed from this table. The IPC measurement retains 100 raw samples after five warmups. It includes
CDP/native IPC/serialization but **excludes trusted input and usable render**.
The restore/export numbers are end-to-end harness operations, not isolated
engine costs. All measurements are ARM64 and cannot close the specified
x64, per-action 300-ms or pending-feedback 100-ms gates. No M2 timing is
relabelled as M3 evidence.

## Open acceptance gates and exclusions

The following remain unverified, not silently waived:

1. Optimized Windows x64 baseline: complete trusted-input-to-usable-render
   samples per action/query class, first-page readiness, documented dataset,
   instrumentation overhead and required thresholds.
2. Actual Narrator, complete keyboard/IME/focus journeys, real Windows
   light/dark/forced-color/reduced-motion settings, zoom, minimum-window and
   window-manager behavior. Emulation/reflow screenshots and jsdom focus tests
   do not prove these, including the second pass's focus-return and
   announcement behavior or the possible duplicate announcement noted above.
3. Actual midnight, DST/timezone change, suspend/resume and clock reversal
   with independently dirty drafts and paused reviews.
4. Packaged painting and safe navigation during deliberate SQLite lock,
   expensive work and disk failure, including measured 100-ms feedback.
5. Full native daily-review and remaining review-action/negative-state
   journeys identified as partial above.
6. Outstanding [M1](milestone-1-acceptance.md) and
   [M2](milestone-2-acceptance.md) native/manual gates, including their
   reproducible x64 baseline. M3 does not retroactively close them.

No AI/provider, recurrence, reminder/tray, sync, collaboration, external
integration, time tracking, installer/signing, updater or public release was
added. No PR or remote publication is part of this implementation.
