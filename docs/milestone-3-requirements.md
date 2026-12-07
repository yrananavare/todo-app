# Cue - Milestone 3 requirements

**Design baseline 1.0 | 7 December 2026 | Implemented; acceptance gates remain open**

Implementation coverage and observed results are in the
[M3 acceptance register](milestone-3-acceptance.md). The requirements below
remain the contract, not a claim that every native acceptance gate has passed.

Milestone 3 completes Cue's **manual Capture -> Clarify -> Plan -> Review**
loop. Choose work deliberately, distinguish deadlines from intentions and
follow-ups, see blocked work, and review commitments without requiring AI.

Companions: [complete design](milestone-3-design.md),
[interactive screen reference](milestone-3-preview.html), and
[portable backup v2 schema](cue-backup-v2.schema.json).
The screen reference uses fictional, memory-only data, not the Cue database.

## 1. Source of truth and inherited obligations

The original Cue brief's third milestone is **"Add deliberate daily planning,
waiting items, and review workflows."** Its task-management sections also
require separate planned/deadline/follow-up dates, optional effort/capacity,
flexible focus picks, advisory WIP, Someday, and projects without a next action.
These are part of this milestone, not optional follow-up features.

Sources inspected for this baseline:

| Source | Consequence |
|---|---|
| Original six-milestone Cue brief, 4 December 2026, session `550c6f1c-a3db-4ee7-b539-28c78a8cd929`, turn 258 | Windows-first Tauri/React/Rust/SQLite, offline/manual first, explicit AI boundaries, original M3 scope. This supersedes the older, differently numbered Electron prototype roadmap. |
| M2 requirements/design baseline 1.0, 6 December, session `689656d1-c246-41cd-ad82-5ea0d111eb15` | M3 owns planning, Waiting, follow-ups, Someday, effort/capacity, WIP and reviews. |
| Current repository revision `d751337201510a30a89443952bb5d59e5baf714a` | Extend the working M2 application; do not scaffold another app. |
| `src/lib/m2.ts`, `src-tauri/src/model.rs`, `domain.rs`, `query.rs`, `database.rs`, `backup.rs` | Preserve typed IPC, canonical validation, aggregate revisions, dataset epoch/generation, receipts, serialized storage, exact views and safe recovery. |
| [M2 acceptance](milestone-2-acceptance.md), [M1 acceptance](milestone-1-acceptance.md), [current backup format](backup-format.md), [README](../README.md) | Existing x64 performance and manual Windows acceptance gaps remain open. M3 design does not close them. |

At design freeze, the inspected baseline had schema v2 and portable backup
v1, without M3 workflows. The subsequent implementation adds schema v3,
backup v2 and the workflows below. Source-baseline observations remain
historical; use the acceptance register for current implementation evidence.

## 2. Scope and decisions

### Included

Deliberate Today and date-specific plans; ordered task selection; flexible
focus picks; optional minute estimates and daily capacity; visible WIP;
Waiting reasons and follow-ups; Someday; manual daily and weekly reviews;
explainable stale-task and missing-next-action checks; persistent planning
preferences and review resume; complete migration/backup/restore support
for the new user data; accessible error, conflict and recovery experiences.

### Excluded

AI/proposals/provider connections (M4/M5); recurring tasks, reminders,
notifications, timers, time tracking, calendar/time-block scheduling, tray
integration, dependency graphs, nested subtasks, sync, collaboration,
external integrations and automatic updates (outside v1); installer/signing
and Windows distribution (M6). Linux/macOS remain deferred and unverified.
No hidden AI, autonomous review, auto-rescheduling, inferred deadline,
automatic completion, purge or hard productivity quota is introduced.

### Confirmed choices and explicit design defaults

| ID | Decision | Authority |
|---|---|---|
| D01 | Title-only capture remains available everywhere and saves to Inbox, not automatically into Today. | Original brief and M2 contract |
| D02 | Deadline, planned date and follow-up are distinct date-only concepts. Moving one never silently changes another. | Original brief; M2 date-only baseline |
| D03 | Highlight up to three focus tasks by default; additional picks remain possible. | Original brief |
| D04 | Optional daily minute budget counts both completed and unfinished planned work. Unknown estimates remain explicit; manual overbooking is allowed with warnings. | User selected `full-day-budget` on 7 December |
| D05 | Started waiting work remains included in WIP. Warnings never block capture, starting work or planning. | User selected `include-started-waiting` |
| D06 | Stale means seven local calendar days without meaningful progress by default; configurable, including off. Retagging or merely reviewing does not reset progress. | User selected `stale_days=7` |
| D07 | WIP warning starts at an advisory limit of three; focus target starts at three. Both are adjustable; neither is a task limit. | Engineering default consistent with D03/D05 |
| D08 | Each task has at most one planned date. Completed entries stay in that plan; reopening does not silently move them. Plans record current intentions, not immutable time logs. | Engineering default |
| D09 | Unfinished older plans appear as Carryovers; no automatic rollover. Waiting selections remain visible in a separate Today section. | Original brief plus explicit interaction default |
| D10 | Waiting/Someday are work modes, separate from Todo/In progress/Done. Waiting retains started state; moving started work to Someday explicitly stops it and removes its plan assignment. | Engineering design for D05 |
| D11 | No default eight-hour budget. An unconfigured day has no capacity limit; zero available minutes is valid. Estimates are optional whole minutes. | Engineering default |
| D12 | Progress includes start, reopen, checklist completion, task completion and an explicit Mark progress action. Other edits and review acknowledgements do not count. | Definition implementing D06 |
| D13 | Reviews are user-opened, individually committed actions with durable local resume, not a queued batch of silent task changes. | Original brief; engineering resume design |
| D14 | Export all new user content in backup v2; read existing v1 backups without silently overwriting M3-only data during Merge. | Preservation of M2 portability guarantees |
| D15 | Review navigation/checkpoints are local workflow state, not a portable review journal. Replace clears them; Merge invalidates changed candidates. | Engineering default; no user notes live in checkpoints |
| D16 | Keep the established calm system light/dark visual system and existing Windows identity/authority boundaries. | M1/M2 baseline |

The remaining numeric limits and mechanics in the design are engineering
defaults, not additional independently approved product decisions. There
are no unresolved product choices blocking this design baseline. The later
explicit implementation request authorized code work; neither this document
nor that request implies installation, publication or a pull request.

## 3. Requirements register

All requirements are **Must** for M3. Design references name sections in the
[complete design](milestone-3-design.md). Scenario IDs refer to section 4 below.

| ID | Requirement and observable outcome | Design | Acceptance |
|---|---|---|---|
| M3-R01 | All M3 workflows work offline, without an account, provider, network or separate service. | Architecture | T01, T32 |
| M3-R02 | Preserve M2 capture, editing, status/checklist consent, taxonomy, lifecycle, recovery and exact-intent retry behavior. | Domain; Architecture | T01, T10, T21 |
| M3-R03 | Expose deadline, planned date and follow-up with distinct labels and independent semantics. No inference or midnight timestamp storage for dates. | Domain; Dates | T02, T18 |
| M3-R04 | Select a date, explicitly add/remove/reorder tasks and save/cancel a durable plan. A task has at most one plan assignment. | Plans; Commands | T03, T04 |
| M3-R05 | Moving a task between dates previews both plans and commits removal/addition atomically; no duplicate or lost assignment. | Plans; Transactions | T04, T20 |
| M3-R06 | Unfinished prior assignments remain visible as Carryovers until explicitly moved, unplanned, completed or removed from active work. Nothing rolls over automatically. | Views; Dates | T05, T18 |
| M3-R07 | Due/overdue work and follow-ups are visible separately from selected Today work; neither automatically enters a plan. | Views; Screens | T05, T07 |
| M3-R08 | Focus target defaults to three, is adjustable, supports keyboard reorder/toggle, and warns without enforcing a maximum. | Capacity; Screens | T06 |
| M3-R09 | Optional effort is a whole-minute estimate with explicit unknown state. Parent estimates cover the whole task, not an additional sum of checklist items. | Domain; Capacity | T06, T17 |
| M3-R10 | A day's optional full-day budget counts completed and unfinished plan entries exactly once; completion does not free planned capacity. | Capacity; Lifecycle | T06, T10 |
| M3-R11 | Unknown estimates and over-budget conditions remain distinct. Do not call a plan feasible or report exact remaining capacity when effort is unknown. | Capacity; States | T06 |
| M3-R12 | Show global started-but-unfinished WIP, including started waiting tasks, with an adjustable advisory limit unaffected by filters/pages. | Capacity; Views | T08 |
| M3-R13 | Waiting requires a plain-text blocking reason and optionally a follow-up date. Entering/leaving Waiting preserves Todo/In progress unless explicitly changed. | Domain; Lifecycle | T07, T09 |
| M3-R14 | Show due, future and undated follow-ups; never interpret one as a deadline, reminder registration or automatic unblocking. | Views; Dates | T07, T18 |
| M3-R15 | Someday is distinct from active commitments. Activate, defer or plan it only through explicit actions with their consequences shown. | Lifecycle; Screens | T09 |
| M3-R16 | Archive, Trash, restore, completion, reopen and plan removal have defined effects on work modes, plan reservations, focus and capacity. | Lifecycle | T09, T10 |
| M3-R17 | Today contains only explicitly assigned work, partitioned into Ready, Waiting, Completed and unavailable reservations without double counting. | Views; Capacity | T05, T10 |
| M3-R18 | Define/test all changed view predicates and counts; waiting/deferred work does not leak into active Inbox, and real deadlines are not hidden. | Views | T11 |
| M3-R19 | Search/filter/sort remain literal, composable and fully paginated. Filters cannot change whole-plan capacity, global WIP or review totals. | Views; Read models | T11, T12 |
| M3-R20 | Daily planning reviews carryovers, deadlines/follow-ups, selected work, focus and capacity; finishing never saves an unapproved draft. | Reviews; Screens | T13 |
| M3-R21 | Weekly review covers Inbox, overdue/stale work, Waiting, missing project next actions, Someday and deliberate planning. | Reviews; Screens | T14 |
| M3-R22 | Default stale threshold is seven local calendar days; adjustable/off; explain the date, threshold and reason for each flag. | Progress; Dates | T15, T18 |
| M3-R23 | Progress and review timestamps have explicit mutation rules. Cosmetic edits, plan moves, waiting changes and Keep do not fake progress. | Progress; Lifecycle | T15 |
| M3-R24 | Identify every project without a live actionable next action, including empty, completed-only, waiting-only and Someday-only projects. | Reviews; Views | T16 |
| M3-R25 | Review offers Keep, Clarify, Defer, Archive and Complete, plus resolve Waiting/plan where relevant. Apply only explicitly selected changes, with existing consent and failure rules. | Reviews; Commands | T13, T14, T21 |
| M3-R26 | Resume daily/weekly progress after restart; recalculate changed candidates; allow explicit restart and finish with remaining work honestly reported. | Reviews; Transactions | T14, T19 |
| M3-R27 | Persist editable focus target, advisory WIP limit and stale threshold with Save/Cancel, validation and backup support. | Domain; Commands; Portability | T17, T24 |
| M3-R28 | Midnight, resume, DST, timezone and backward-clock changes refresh derived labels without rewriting dates, drafts or plans. | Dates; States | T18 |
| M3-R29 | Verified, non-destructive schema-v2-to-v3 migration preserves all old data, identities, ordering, epochs and receipts; v1 upgrades remain supported. | Migration | T22, T23 |
| M3-R30 | Task/plan/review composite changes, revisions, generation and operation receipt commit atomically; no partial plan movement or deferred task with a dangling plan. | Transactions | T04, T20 |
| M3-R31 | Reject stale task/plan/settings/review revisions, changed generations and pre-replace epochs; preserve drafts for explicit comparison/reapply. | Commands; Transactions; States | T20, T21 |
| M3-R32 | Exact-intent retries, legacy receipt replay and uncertain-outcome handling remain correct after later edits and restart. | Transactions; Migration | T21, T23 |
| M3-R33 | Backup v2 exports the entire collection, all plan reservations/budgets, settings and task metadata, including archived/Trash content; never just a filtered view. | Portability; Schema companion | T24 |
| M3-R34 | Validate and import v1 through an explicit compatibility conversion; Merge preserves absent M3 fields, while Replace explicitly reports what will be cleared. | Portability | T25 |
| M3-R35 | Resolve v2 task, date-keyed plan, cross-date assignment and settings conflicts explicitly. Never choose larger revisions/timestamps automatically. | Portability | T26, T27 |
| M3-R36 | Replace, including an empty dataset, requires exact confirmation and adopts a valid whole graph/new epoch without retaining invalid local checkpoints. | Portability | T27 |
| M3-R37 | Pre-import and pre-migration recovery remain verified, durable and mandatory; cancellation, IO failure and oversize data never justify unsafe fallback. | Migration; Portability | T22, T28 |
| M3-R38 | Distinguish loading, empty, no results, dirty, pending, known failure, committed/read failed, unknown, stale and incompatible-data states with actionable copy. | States | T29 |
| M3-R39 | Keep capture/editor/planner drafts independent; guard navigation, close, import and settings changes; keyboard/IME behavior and focus restoration are specified. | Interaction | T19, T29, T30 |
| M3-R40 | Keyboard/Narrator, system themes, forced colors, reduced motion, 200% zoom and 320-CSS-pixel reflow cover the full new workflow. | Visual; Interaction | T30 |
| M3-R41 | Main-window typed commands only; no raw SQL/path authority, network, content logging, browser task storage or execution of untrusted content. | Architecture; Errors | T32 |
| M3-R42 | Meet native responsiveness and complete-result targets on the specified x64 baseline without weakening correctness or hiding records. | Performance | T31 |
| M3-R43 | Use isolated development/acceptance identities and disposable fixtures; never test migrations, imports or failures against normal-use/M1/M2 datasets. | Performance; Handoff | T33 |
| M3-R44 | Ship implementation coverage/evidence and truthful limits separately from this design; inherited acceptance gaps remain visible. | Handoff | T33, T36 |
| M3-R45 | Schema/IPC/portable validation applies identical field, date, counter, Unicode and graph rules; rejects the whole invalid request/file. | Domain; Commands; Portability | T17, T28 |
| M3-R46 | Review queues are current snapshot-derived views, not permission to apply stale actions; marks never permanently hide changed or still-stale work. | Reviews; Read models | T19, T20 |
| M3-R47 | SQLite, file IO, graph validation and hashing remain on bounded blocking workers; safe UI stays responsive while work is pending. | Architecture; Performance | T31, T34 |
| M3-R48 | Deliver every original M3 feature with complete requirements, screen/state designs, data/IPC/upgrade/restore contracts and observable acceptance; no unowned placeholder features. | All sections | T35, T36 |

## 4. Acceptance specifications

These are **acceptance pass conditions**, not a blanket report of executed native tests.
UI means focused React tests; storage means real file-backed Rust/SQLite tests.
Native means an optimized, isolated Tauri/WebView2 executable, not this HTML.

| ID | Scenario and exact pass condition | Evidence layer |
|---|---|---|
| T01 | Offline capture -> edit -> plan -> close/reopen preserves canonical task/plan identity; capture from Today still goes only to Inbox. Existing M2 journeys remain functional. | UI, storage, native |
| T02 | Set different deadline/planned/follow-up dates, change each independently, and verify unchanged others across restart. Invalid Gregorian dates reject, blank clears only its labelled field. | UI, storage |
| T03 | Save/cancel an empty/nonempty plan; add/remove/reorder/focus; explicit no-change save; date navigation; no writes from selection or Cancel; all saved fields survive restart. | UI, storage, native |
| T04 | Move a task from day A to B with source/target revisions; cancel, stale-source and injected failure leave both plans unchanged. Successful move has exactly one assignment and one receipt. | UI, storage, crash worker |
| T05 | Mixed Ready/Waiting/Done/archived/Trash fixtures produce exact Today sections; old unfinished assignments appear as carryovers, not Today. Due/overdue/follow-up items are separate and never auto-selected. | UI, storage |
| T06 | Known 90 + 45 + completed 30 minutes produces 165 planned minutes against budget 150, even after completion. One unknown additionally reports one unestimated, not a fitting plan. Budgets null/0/1440 and 4 focus picks with target 3 remain usable with correct warnings. | UI, storage |
| T07 | Waiting without a reason rejects; optional follow-up null/past/today/future sorts correctly; resolving waiting retains prior started state and does not change a deadline or plan. Done/archived/Trash follow-ups are not active reminders. | UI, storage, native |
| T08 | Two active In progress plus two waiting In progress count as WIP 4, regardless of filter/page. Todo waiting does not count. Limit 3 warns, null disables warning, starting/capturing still works. | UI, storage |
| T09 | Move a planned, started waiting task to Someday: preview clearing blocking fields, stopping work and removing assignment. Commit all or none. Activating Someday does not auto-plan; Activate and plan is an explicit composite action. | UI, storage |
| T10 | Complete/reopen with checklist consent; archive/delete/restore planned tasks. Capacity retains reservations until explicit removal; unavailable entries are labelled, not active work. Plan removal never deletes the task or changes its deadline. | UI, storage, native |
| T11 | Cartesian fixture across status/work mode/project/lifecycle/dates matches every view and count. Inbox excludes Waiting/Someday; Upcoming still exposes their real deadlines; all old lifecycle views retain their meaning. | Storage, UI |
| T12 | 0/1/100/101/1001 items, literal Unicode search and every new filter/sort, stable pagination and stale cursors; hidden rows still contribute to whole-plan/WIP summaries; no duplicates or unreachable results. | Storage, UI |
| T13 | Complete daily review without automatically selecting overdue work; change a draft then cancel; finish blocked on pending/unknown writes; explicit unfinished counts when steps are skipped. | UI, native |
| T14 | Weekly steps cover all categories; Keep/Clarify/Defer/Archive/Complete have exact effects; pause/restart/finish; reopening resumes only acknowledged progress and task changes. | UI, storage, native |
| T15 | At threshold 7, local age 6 is not stale and age 7 is stale. Retag/rename/reorder/Keep/waiting/follow-up edits do not reset age. Start/reopen/checklist completion/complete/Mark progress do. Off suppresses only stale flags, not deadlines/follow-ups. | Deterministic clock, storage |
| T16 | Empty, all-Done, only-Waiting, only-Someday and archived-only projects lack an actionable next action. A live active Todo/In progress task satisfies the check, including one planned in the future. Removing a project leaves tasks intact. | Storage, UI |
| T17 | Exercise null, zero, upper bound and upper-bound+1 for effort, budget, preferences and safe counters; Unicode reason limits/controls; illegal Someday/In progress and non-waiting blocker fields reject without partial writes. | UI, storage, contract |
| T18 | Local midnight, month/year/leap boundaries, DST, timezone/resume and clock reversal change labels only. A draft open across rollover remains based on its original date with an explicit refresh/review choice. Date arithmetic clamps at years 0001/9999. | Clock, UI, native resume |
| T19 | Resume review with a changed task, removed project, different date or imported dataset: changed candidate reappears, missing candidate is explained, and old reviewed marks do not hide new work. Navigation/close preserves independent drafts or asks to discard. | UI, storage |
| T20 | Change a task, source/target plan, settings, review run or dataset after reading. Reusing numeric revisions after Replace still rejects old epoch. Explicit reapply uses fresh comparisons and new intent, never force-overwrites. | UI, storage |
| T21 | Lost reply before/after commit, failure on retry, same ID with changed payload, later edit then replay, and acknowledged write with failed refresh. Exactly one effect; historical acknowledgement is not presented as current state. | UI, storage, crash worker |
| T22 | Exact v2 and v1 fixtures migrate to v3 after verified recovery; all prior data/receipts/order/high-water values remain valid. Inject every migration/backup failure and reopen the original or complete new version, never a partial schema. | Storage, native isolated roots |
| T23 | Reopen v3 idempotently; read old task/import receipts without rewriting their request hashes or acknowledgements. Unknown/newer/malformed schema or invalid control records fail closed without reset. | Storage, contract |
| T24 | Full v2 export -> strict validation -> replace in isolated storage -> export compares all promised fields/relationships/order/settings. Include empty plans, unknown estimates, completed/archived/Trash reservations, Waiting and Someday. No receipt/path/checkpoint leakage. | Storage, native file dialogs |
| T25 | v1 Merge keeps local work mode/estimates/progress/review/plan/settings for existing tasks, defaults only new tasks, and previews affected capacity. v1 Replace warns that all M3 plan/settings state is reset, then requires exact REPLACE. | Storage, UI |
| T26 | v2 Merge resolves groups then tasks then whole date plans then cross-date duplicate assignments and settings. Keep-local/incoming/safe edited-plan choices are explicit; incoming revision/time never wins automatically. Final graph must be valid before Apply. | Storage, UI |
| T27 | Incoming Someday against a local plan, opposing task choices, duplicate cross-date task assignments, empty plan versus absent date, and settings conflicts all have explicit resolution paths. Replace includes empty data and resets review checkpoints atomically with a new epoch. | Storage, UI |
| T28 | Duplicate JSON keys/IDs/dates/assignments, dangling links, invalid fields/dates, unknown keys/version, oversized/deep input and recovery/publication failures reject wholly. Cancel changes nothing. Existing recovery copies stay usable and intact. | Parser, file IO, native |
| T29 | Exercise every S01-S18 state in the design. Correct scope/date/draft retained; buttons reflect whether correction, read retry, exact-intent retry or explicit conflict review is safe. No false save/empty screen. | UI |
| T30 | Keyboard/Narrator journeys for plan reorder, date fields, dialogs, focus picks, review, settings and conflict recovery; system light/dark/forced colors, reduced motion, zoom/reflow and minimum window. | UI, manual native |
| T31 | Measure the design's x64 native targets with the specified complete dataset and trusted input; keep raw samples, environment and architecture. ARM64 measurements are labelled supplementary. | Optimized native |
| T32 | Reject unauthorized windows/raw SQL/arbitrary paths/unknown fields; render hostile reason/title as literal text. No external request, browser task storage or content in diagnostics. | Contract/config, native |
| T33 | Preserve normal-use and prior acceptance databases/evidence; test only a separately identified M3 build/root. Document remaining M1/M2 gates rather than declaring them passed. | Harness, handoff |
| T34 | Bounded SQLite lock, expensive review scan, export/import and injected disk failure preserve UI painting and safe status/navigation; pending writes cannot be bypassed. | Storage, optimized native |
| T35 | Walk every screen and transition against the requirements and state catalogue; verify the prototype's purpose/limits and no missing review category or unlabelled simulated feature. | Design review |
| T36 | Requirements-to-implementation-to-evidence map covers R01-R48 and T01-T36; documentation states actual schema/format/commands, upgrade/recovery steps, exclusions and unverified native gates. | Handoff |

## 5. Definition of done

**Design done:** this register, the complete behavioral/technical design,
reviewable screen/state reference and strict structural backup schema agree.
The confirmed decisions are incorporated, every requirement maps to an
observable scenario, and significant boundaries are explicit.

**Implementation done:** the implementation meets every Must
requirement, preserves M2 behavior except the explicitly designed new-mode
predicates, and supplies real evidence for the scenarios above.

**Milestone accepted:** applicable native performance/accessibility,
upgrade/recovery and inherited acceptance gates actually pass on the declared
Windows baseline. An attractive prototype, passing mocked tests, or this
completed design package is not milestone acceptance.
