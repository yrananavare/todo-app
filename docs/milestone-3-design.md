# Cue - Milestone 3 complete design

**Design baseline 1.0 | 7 December 2026 | Implemented; acceptance tracked separately**

Read the [requirements and acceptance register](milestone-3-requirements.md)
for scope, sources and confirmed decisions. Review the
[interactive screen reference](milestone-3-preview.html) alongside this
document. [Backup v2 JSON Schema](cue-backup-v2.schema.json) is the structural
contract; graph and canonical-text checks below are additional requirements.

The implementation extends repository revision
`d751337201510a30a89443952bb5d59e5baf714a`, not a new scaffold.
See [current implementation and evidence](milestone-3-acceptance.md).
The following remains the design contract; future-tense migration and
acceptance instructions are not claims of unperformed runtime validation.

## 1. Domain

### Existing fields and new task fields

Keep M2 IDs, titles, notes, status, importance, deadlines, taxonomy, checklist,
timestamps, revisions, capture order, archive and Trash rules.
`status` remains `todo | in_progress | done`. Add:

| Field | Canonical contract |
|---|---|
| `workMode` | `active | waiting | someday`; default `active`. Orthogonal to status/lifecycle. |
| `waitingReason` | Required nonblank text when waiting, otherwise null. Normalize CR/CRLF to LF, Unicode boundary-trim, 1-1000 Unicode scalars; allow LF/tab, reject other C0/C1 controls and invalid Unicode. Render literally. |
| `followUpOn` | Gregorian `YYYY-MM-DD` or null; non-null only when waiting. It is not a deadline or reminder. |
| `estimateMinutes` | Null (unknown) or whole integer 1-1440; no fractions, zero, negative, implicit estimate, unit guessing or silent clamp. |
| `lastProgressAt` | Canonical UTC millisecond timestamp. Rules in Progress. Not the generic `updatedAt`. |
| `lastReviewedAt` | Canonical UTC millisecond timestamp or null; last explicitly acknowledged task-review action, not last screen visit. |
| `plannedOn` / `planRevision` | Read-model projections from the single plan assignment, or null. **Not stored on tasks or exported as duplicate fields.** |

All timestamps keep M2's year 0001-9999 UTC millisecond format; calendar dates
are not stored as timestamps. All revisions/counters are positive JSON-safe
integers, never wrapped. New capture uses active/Todo, null new optional
fields, `lastProgressAt=createdAt` and no plan assignment.

The editable task DTO adds only `workMode`, `waitingReason`, `followUpOn` and
`estimateMinutes` to M2's editable fields. Progress/review timestamps, plan
projections and other metadata are read-only in ordinary editor requests;
reject attempts to supply them. Native actions and validated import are the
only writers of those metadata fields.

Waiting details persist on a completed/archived/trashed waiting task as
historical content. They create no active follow-up outside live open work.
Reopen preserves work mode; it does not imply that a blocker was resolved.
Someday may be Todo or Done, never In progress, and cannot have a plan entry
in any lifecycle. No task has both waiting and Someday modes.

### Plans and preferences

`DayPlan = {date, budgetMinutes, entries, createdAt, updatedAt, revision}`.
The date is its identity. `entries` is an ordered list of
`{taskId, focus}`; array order is canonical. A task ID occurs at most once
across **all** plans, including historical, completed and unavailable entries.
All referenced tasks exist. An empty plan is valid and retained, not deleted
and recreated with revision 1. Reading a nonexistent date returns a virtual
empty plan with `revision:null`, not a database write.

`budgetMinutes` is null (not configured) or a whole integer 0-1440. An absent
plan has null budget. There is no weekday template, inherited eight-hour
budget, recurrence, calendar availability or actual time tracking.

`PlanningSettings = {focusTarget, wipLimit, staleAfterDays, revision, updatedAt}`:

| Setting | Default | Valid values / meaning |
|---|---|---|
| `focusTarget` | 3 | Whole 1-99; advisory count, never a hard selection cap. |
| `wipLimit` | 3 | Null disables the warning; otherwise whole 1-99. |
| `staleAfterDays` | 7 | Whole 0-3650; 0 disables stale highlighting only. |

Settings are an explicit Save/Cancel form, not autosaved browser preferences.
Changing them never modifies a task or existing budget. Review and planning
reads share the same authoritative settings snapshot.

## 2. Plans

**Choose -> preview -> Save plan.** Task selection, focus, ordering and budget
are one planner draft. A dirty dot and "Not saved" text persist until native
acknowledgement. Cancel/discard restores the entire canonical plan.

Adding live open active or waiting work is allowed. Selecting waiting work
keeps it blocked, labels it, and counts its estimate; planning does not resolve
the blocker. Selecting a Someday task requires **Activate and add to plan**,
showing the mode change before it is included in the same atomic save.
Already-completed or unavailable work cannot be newly added/moved to another
date. Existing such reservations can be reordered, unfocused or removed.

If a chosen task is already assigned to another date, show **Move from
[source date] to [target date]**. The source remains unchanged while drafting.
Save explicitly applies both plans; Cancel applies neither. A task cannot be
silently copied to multiple dates. Moving a focus pick carries its focus flag,
with an editable target preview and advisory focus warning.

Removing an entry is **Remove from plan**, never Delete task. It clears only
that reservation, not task content, status or dates. Source/target revisions
are pinned when the move was reviewed. All touched plan revisions increase
once per real change, with one dataset generation and receipt for the command.

Plans for past dates remain inspectable and deliberately editable, labelled
**Past plan - changes edit recorded intentions, not a time log**. No frozen
historical estimates or completion analytics are promised. A task's current
estimate drives its one current reservation; editing that estimate visibly
recalculates that plan, including a past plan.

A full compact entry-ID/focus vector is read for editing/reorder consistency;
task summaries and picker results page in blocks of 100. No silently truncated
plan or "first 100 only" save. Every retained entry is present in the submitted
vector, including hidden sections and filter matches. Filtering changes
visibility, never the draft's other selections. Reorder acts on canonical
positions; disable it under a filtered ordering with **Clear filters to reorder**.

## 3. Capacity and focus

Full-day load is the sum of known estimates for **all** plan entries, counted
once each: ready, waiting, completed, archived and trashed reservations.
Completed work remains counted. This is a commitment estimate, not remaining
work or a timesheet. Checklist items have no separate effort and are not
added again. Show completed planned minutes as a labelled subset.

| Situation | Required presentation |
|---|---|
| No budget | `165 min planned; no capacity set`. Offer Set capacity; do not assume 480 minutes. |
| Complete estimates, within budget | `165 of 240 min planned; 75 min unallocated`. |
| Unknown estimates | `At least 165 of 240 min planned; 1 task unestimated`. Do not claim "75 min free" or "fits". |
| Known total exceeds budget | `15 min over capacity`, with the known amount and unknown count separately. |
| Zero budget | Any positive known load is over; unknowns are still unknown, not zero. |
| Unavailable reservations | `N archived/trashed reservations included`. Expand to inspect or Remove from plan. |

Archived/Trash tasks never become active Today rows. Retained reservations
appear in a separate read-only-content section and count until explicitly
removed. Removing their **plan link** is permitted; it is not editing Trash
task content. Restore restores task lifecycle, not a separately removed plan.
This distinction prevents hidden load and preserves recoverability.

The focus warning counts selected **live open** focus picks, including
waiting picks. Completed/unavailable focus flags remain stored but do not
consume today's focus target. Count four with target three as **4 focus picks;
target 3**, with a warning and an enabled Save button.

WIP is the global count of live tasks with status In progress, including
waiting work regardless of plan/project/search/page. Show the waiting subset.
Someday cannot be In progress. If count exceeds a configured limit, warn but
allow capture, start, plan save and review. Reducing a limit never changes
statuses automatically.

## 4. Lifecycle

`live = archivedAt is null AND trashedAt is null`; `open = status != done`.
Task content remains read-only in Trash except restoration. Plan membership
is a separate aggregate with explicit operations.

| Explicit action | Atomic effect / consent |
|---|---|
| Start active Todo | Set In progress; record progress. Plan/deadline unchanged, even if WIP warning appears. |
| Mark waiting | Require reason; set waiting mode and optional follow-up; preserve status, deadline, plan, focus and progress time. |
| Resolve waiting | Set active; clear waiting reason/follow-up; preserve Todo/In progress and plan. Copy explains those fields will be cleared. Not itself evidence of progress. |
| Change follow-up | Modify only follow-up and ordinary update metadata. Never shift deadline or reset progress. |
| Move to Someday | Clear waiting fields, set mode Someday; if In progress, explicitly set Todo. Remove any plan reservation in the same transaction. Show all consequences and require confirmation. Deadline/estimate/checklist remain. |
| Activate Someday | Set active; preserve Todo/Done, estimate and real deadline. No automatic plan or start. |
| Activate and plan | For live open Someday only, explicitly set active and assign the selected date atomically. |
| Complete | Existing complete-all-incomplete-checklist consent remains mandatory. Set Done/completion time/progress; keep mode, blocker history, deadline, estimate, plan and focus. |
| Reopen | Set Todo and clear completion time, preserving checklist, mode and plan. Record progress. A prior date becomes a carryover; waiting remains waiting. |
| Add/uncheck incomplete checklist on Done | Existing explicit reopen consent remains; no inconsistent Done/incomplete aggregate. |
| Archive/unarchive | Only lifecycle and ordinary update metadata change. Plan reservation remains, moves between active/unavailable sections. |
| Delete/restore/Undo | M2 recoverable Trash semantics remain. Reservation stays unless separately removed; deletion toast names that consequence. |
| Remove from plan | Only plan link/order and plan metadata change; task revision/content/status/deadline unchanged. |
| Mark progress | Live open active/waiting task only; explicit acknowledgement sets progress time, preserving mode and all dates. No activity journal or inferred work. |
| Keep in review | Set `lastReviewedAt`, not `lastProgressAt`; record the reviewed candidate signature. |

Editing mode inside the task editor uses the same transition rules, not a
bypass. Staging Someday or activation can include an explicit plan consequence
in the Save preview. A general task update cannot independently write
`plannedOn`; only the plan aggregate can. Composite effects are acknowledged
together, never "task saved, plan cleanup failed."

## 5. Progress

Capture initializes `lastProgressAt`. A real transition to In progress,
reopening a Done task, any checklist false-to-true transition, completion, or
explicit Mark progress sets it to native time. One aggregate command updates
it once. Repeated setting of the same status, replay, unchecking a child,
editing titles/notes/groups/importance/estimates/dates, adding/removing/reordering
children, waiting/activation, plan moves and review Keep do not reset it.

An explicit review task action records `lastReviewedAt` only after its task
change succeeds. Opening an editor then cancelling does not count. Project
review marks stay in the local review checkpoint; they do not fabricate a
task progress event.

Stale candidates are live open active **or waiting** tasks with local calendar
age at least `staleAfterDays`, unless that setting is zero. Age is the
nonnegative number of local calendar-day boundaries between the local date
of `lastProgressAt` and today's native local date. A timestamp in the future
has age zero with a clock-warning detail, not a negative age or silent rewrite.
Waiting with a future follow-up may still be stale; show both facts.

Show **No progress recorded for 7 days; threshold 7 days** and the actual
last-progress date. Never infer progress from `updatedAt` or use "neglected"
as a judgment. Keep does not hide stale work from later reviews; the next
new review evaluates it again.

## 6. Views and read models

### Membership and counts

| Surface | Exact membership / counts |
|---|---|
| Inbox | live AND open AND active mode AND projectId null. Explicitly moving to Waiting/Someday removes it from active Inbox; plain planning does not. |
| All tasks | All live tasks, including Done and all work modes. |
| Today | The plan for native today. Partition entries by lifecycle first (unavailable), then Done, then Waiting, otherwise Ready. No task in two plan sections. |
| Carryovers | live open tasks with an assignment before native today. No automatic reschedule; sort prior plan date ascending then stored position. |
| Deadline attention | live open tasks with deadline <= native today, including Waiting/Someday; group overdue vs Due today. Label mode and existing plan instead of adding them to Today. |
| Upcoming | M2's deadline view: live open tasks with any deadline, including Waiting/Someday and distant/past dates. Do not mix planned/follow-up dates into deadline ordering. |
| Waiting | live open waiting tasks; follow-up due/overdue, future, then no date. Past follow-ups are not overdue deadlines. |
| Someday | live open Someday tasks. Any retained real deadline is visible; deferring is not deadline forgiveness. |
| Project | All live assigned tasks including Done/all modes. Existing total open/completed counts retained; add labelled actionable and waiting counts. |
| Missing next action | Every project with zero live open active-mode tasks. Empty, completed-only, waiting-only and Someday-only projects qualify. A future-planned active task is still actionable. |
| Completed / Archived / Trash | Exact M2 lifecycle predicates retained, across all work modes. Waiting metadata here is historical. |
| Review | The current step's predicate over a fresh common snapshot; counts before optional search and before reviewed-in-this-run suppression are separately labelled. |

An item may appear in both an attention list and a plan, with a **Already
planned [date]** label. Attention counts are not added together as a distinct
task total; native summaries deduplicate IDs where a combined total is shown.
Plan totals, WIP and review category counts never derive from loaded rows.

### Search, sort and snapshots

Reuse M2 literal NFC/full-casefold title/notes search, 150 ms debounce,
immediate Enter/clear, OR-within-tags and AND-between-dimensions. New work-mode
and planned-date filters compose with existing filters. Waiting additionally
filters follow-up `any | due | future | none`; due means <= native today.
Do not silently start searching blocker text as a semantic search feature;
its text is visible in Waiting and the editor.

The native filter extension is `workModes: WorkMode[]` (empty means any;
OR within the array) and `planned: {kind:"any" | "unplanned" | "before_today" |
"today" | "after_today"} | {kind:"on_date", date:DateOnly}`. Only `on_date`
accepts/requires a date. These compare the single assignment, never a
deadline; unplanned tasks match only `any`/`unplanned`, not date buckets.
AND these dimensions with existing filters. Fixed-mode views explain their
scope and do not offer contradictory mode choices. Status choices exclude
In progress in Someday; view changes clear incompatible filters explicitly,
following the M2 scope-transition rules.

Today defaults to saved order within sections, with focus visibly marked,
not silently reordered. Plan editor shows full saved order. Waiting sorts
follow-up date ascending, null last, then capture order descending.
Someday defaults to capture order descending. Review stale sort is
last-progress local date ascending then capture order; deadline sort uses
deadline then capture order. Every other sort retains M2 stable tie-breaking.

Extend the existing **combined browse snapshot** rather than joining
independent task/catalog/plan/settings reads in the frontend. A read returns
`epoch`, `generation`, native `localDate`, settings revision, exact totals,
relevant plan headers, a 100-row page and opaque cursor. Clock-sensitive
cursors additionally bind the review threshold/settings revision and section.
Mutation/date/settings change invalidates them; restart pagination without
mixing old/new rows. Preserve the last visible result and draft on refresh
failure; do not cache away changed content to meet performance targets.

## 7. Dates

All three user dates are valid Gregorian strings in years 0001-9999.
Never parse a date-only value by converting local midnight to UTC and back.
Day calculations use checked calendar arithmetic, clamped at the supported
year bounds; not milliseconds divided by 24 hours.

The Rust boundary evaluates native today once per combined read. Refresh on
visibility/resume and at most every 60 seconds while visible; compare the
evaluated date before replacing date-sensitive results. DST/timezone/clock
changes can affect derived categories, never stored dates.

With a dirty plan at midnight: show **The day changed. Your unsaved plan is
still for 7 December.** Offer **Keep editing 7 December** or **Review 8
December**, with the normal save/discard guard. Never redirect Save to the
new day. A future planner labels deadlines **Due by selected day**, not
"overdue" relative to a future date. Overdue itself always uses native today.

## 8. Reviews

### Daily

1. **Resolve carryovers:** inspect old unfinished assignments; keep on the
   existing day, move to the chosen day, remove from plan, defer or complete.
2. **Inspect attention:** overdue/due-today deadlines and due follow-ups;
   missing/stale work is not auto-selected.
3. **Choose work:** open the normal planner, choose focus, estimates and budget;
   inspect Waiting, WIP and unknown/over-capacity warnings.
4. **Finish:** show saved plan counts and remaining unresolved attention.
   Finish never applies uncommitted draft changes.

### Weekly

1. **Inbox:** Keep or Clarify titles/notes/checklist/project explicitly.
2. **Deadlines and stale work:** show separate explainable reasons; allow Keep,
   Clarify, Defer, Archive or Complete.
3. **Waiting:** inspect due/future/undated follow-ups and blockers; resolve or
   explicitly change follow-up. Do not invent one.
4. **Projects:** inspect those without an actionable next action. Create a
   title-only Inbox task and explicitly assign it using the existing editor,
   or activate/clarify existing work. No generated tasks or project deletion.
5. **Someday:** Keep, activate, explicitly plan, archive or complete.
6. **Plan and finish:** optionally edit Today/a future plan; report remaining
   work, including skipped steps, without claiming "Inbox zero".

Each action commits immediately through the ordinary command path plus its
review acknowledgement; this is not a final "apply all" wizard. Cancel a
later screen does not roll back earlier acknowledged changes. All writes
remain pessimistic with explicit errors and draft retention.

### Resume and changed candidates

One unfinished run per kind is allowed. `Start review` creates it explicitly;
`Continue` resumes; `Start fresh` requires confirmation and ends the old run
without undoing its actions. Switching/closing pauses naturally; no timer,
background schedule or automatic review start. A run opened on a previous
date shows its original anchor and **Reviewing current data**.

Persist kind, anchor date, step, timestamps, revision and local reviewed marks.
Marks contain only step, entity kind/ID, outcome, native signature and time,
no free-text journal. Task signatures cover decision-relevant content,
lifecycle/progress, current category reason and plan assignment. Exclude
`lastReviewedAt`, generic `updatedAt` and the numeric revision so reviewing
the same task in another step does not itself invalidate an earlier mark.
Project signatures cover identity/name and actionable-task membership.
Store post-action signatures; action preconditions still use live revisions.

On each step read, derive candidates from current data. Suppress a
reviewed-in-this-run item only while its signature and current reason still
match. Changed tasks reappear with **Changed since reviewed**. Removed groups
are reported as no longer available, not acted on by old ID. Category counts
show total, reviewed and remaining separately. Marks never alter ordinary
Today/Waiting/stale lists, and a new run starts without prior suppressions.

Finish is available after no dirty/pending/unknown mutation remains. If
steps/items remain, label **Finish with N items left to review** and require
explicit confirmation. This combined count is distinct entity-kind/ID pairs
with at least one remaining category, not the sum of overlapping step rows.
Completion only marks the run complete; no automatic
task changes, planning, review-date reset for skipped items, or quota.

## 9. Screens

The [prototype](milestone-3-preview.html) is a navigable, fictional reference
for these screens. Its theme, width and scenario switches are review tools,
not proposed product settings. It deliberately does not simulate native
durability, migrations, file IO or reliable operation receipts.

| Screen | Composition, actions and empty state |
|---|---|
| U01 Today | Existing navigation/capture; date/title; Plan day; capacity/focus/WIP summary; Ready, Waiting, Completed, unavailable reservations; separate Carryovers and deadline/follow-up attention. Empty: "Nothing chosen for today. Your Inbox and overdue work are still available." |
| U02 Plan day | Explicit date, budget and estimates; full ordered chosen vector; focus toggle, Move up/down, Remove from plan; searchable/paged picker with source-date and mode labels; persistent Save/Cancel. Move/activation consequences visible before Save. |
| U03 Task editor | Preserve M2 fields and checklist; add Work mode, conditional blocking reason/follow-up, estimate, progress/review details. Deadline and plan-link controls separated. Plan link opens the planner, not a second date input with competing authority. |
| U04 Waiting | Follow-up due, future and no-date groups; blocker, started state and current plan shown. Resolve waiting, change follow-up, open editor. Empty: "No live waiting tasks." |
| U05 Someday | Deferred tasks with retained deadlines; Activate, Activate and plan, editor/archive. Empty: "No Someday tasks. Deferring never changes a real deadline." |
| U06 Daily review | Four labelled steps, current counts, one ordinary task/planning action at a time, Continue later, finish summary with unresolved counts. |
| U07 Weekly review | Six labelled steps; reason and progress/follow-up dates; task/project actions; skipped/changed candidates visible; resume and honest completion. |
| U08 Planning settings | Focus target, optional WIP warning limit, stale threshold/off; meaningful-progress definition; Save/Cancel. No AI, scheduling or OS preference panel. |
| U09 Consequence confirmation | Explicit source/target dates or stop-work/unplan/clear-blocker effects; Cancel first; action-specific affirmative label. Existing checklist/destructive consent retained. |
| U10 Conflict comparison | Canonical versus drafted task/plan/settings, both plan dates when moving, changed taxonomy/eligibility; refresh/review, keep draft or discard. No Force overwrite. |
| U11 Backup compatibility | Existing M2 wizard extended with format version, plan/settings counts, v1 conversion warning, plan/assignment/settings conflicts and recovery preview. No new file authority. |
| U12 Review completion/resume | Saved actions versus skipped/remaining counts, last acknowledged step/date, Continue or explicit Start fresh. Never a productivity score. |

Today wide layout:

```text
Cue / navigation | Today - Monday 7 December           [Plan day]
                 | [Title-only capture ..............] [Add to Inbox]
                 | At least 190 / 240 min | 1 unknown | WIP 3 / 3
                 | Ready                         Waiting (blocked)
                 | [focus] Draft checklist 90m    Review notes 45m
                 | Book checkup 30m               Follow up today
                 | Sketch idea - estimate unknown
                 | Completed: expense report 25m (still in budget)
                 | Carryovers / Deadlines / Follow-ups (not selected)
```

On a narrow viewport use one content region and stacked sections; open editor
or planner with Back rather than an overflowing side drawer. Capture remains
available through its labelled action and existing dirty guard.

## 10. States

| ID | State | Truthful copy and safe actions |
|---|---|---|
| S01 | Initial loading | "Loading your plan..." No empty-day claim; safe capture only after canonical epoch is available. |
| S02 | Empty day/queue | Distinguish no saved selections from no tasks, and no category candidates from a finished review. Offer the relevant picker/next step. |
| S03 | Filtered no results | "No matches in Waiting." Show active filters and Clear; retain true totals/plan load. |
| S04 | Dirty | "Not saved." Save/Cancel; navigation uses the common guard. |
| S05 | Saving | "Saving plan..." Gate repeated writes and destructive navigation synchronously; retain visible prior plan and draft. |
| S06 | Saved | Only after native commit: "Plan saved for 7 December." Announce affected source date if moved. |
| S07 | Known not committed | "Plan wasn't saved. Your choices are still here." Keep editable draft, error details and manual retry. |
| S08 | Outcome unknown | "We couldn't confirm this change." Freeze exact intent read-only; check/retry the same operation. No new ID or changed draft until settled. |
| S09 | Committed, refresh failed | "Saved; the view could not refresh." Retry read only, never repeat the mutation with a new ID. |
| S10 | Revision/generation conflict | "The plan changed while you were editing." Compare all affected data; explicit fresh-revision reapply or discard. |
| S11 | Stale list/cursor | "Showing earlier results." Preserve content, filters and draft; refresh current snapshot without mixing pages. |
| S12 | Unknown effort / over capacity / WIP | Independent advisory notices, exact counts and enabled Save/capture. No "safe/feasible" claim with unknowns. |
| S13 | Day/clock changed | Keep draft's target date; explain changed derived labels and offer reviewed refresh. |
| S14 | Blocked/deferred consequence | Show waiting reason or explicit stop/unplan/clear-blocker preview before changing mode. |
| S15 | Review resumed/changed | Original run date, acknowledged step and changed/new/removed candidates; no silent completion or automatic action. |
| S16 | Backup compatibility/conflict | v1 conversion or v2 graph consequences, unresolved choices and disabled Apply until resolved; selection itself changes nothing. |
| S17 | Unsupported/corrupt storage | Blocking preservation/upgrade/recovery guidance, safe technical details; no reset or false empty list. |
| S18 | Unavailable plan reservation | Archived/Trash badge, estimate counted, read-only task details; explicit Remove from plan or normal lifecycle recovery. |

The prototype's scenario control renders these states or their relevant
screen. Error scenarios are labelled simulated. Production copy never says
"saved" merely because the prototype can change in-memory state.

## 11. Interaction and visual system

Reuse `src/styles.css`: Segoe UI/system fonts, 4/8/12/16/24/32/40/48 spacing,
8px control/12px panel radii, at least 44px targets and 16px/24px body text.
Canvas/surface/text/accent light tokens remain
`#F6F7F5 / #FFFFFF / #1E2926 / #26614E`; dark remains
`#111916 / #1A2420 / #F0F5F1 / #90D6B1`. Preserve existing muted/error/warning/
control/focus tokens. No remote assets, dashboards, custom chrome or new brand.

Initial native size remains 1024x768 logical pixels, minimum 640x480. Reflow at
320 CSS pixels under zoom; wide navigation remains about 192px. Task text
wraps and isolates direction. Essential information is never hover-only,
color-only or hidden behind a disabled control without adjacent explanation.

Keep Ctrl+N capture, Ctrl+F scoped search, Ctrl+S save active editor/planner/
settings (not an inactive pane), IME-safe capture Enter, multiline notes Enter,
Escape safe cancel/guard and native Tab order. No global OS shortcuts.
Reorder has labelled Move up/Move down controls; no drag-only interaction.

Capture, editor and planner have separate immutable bases/drafts. Starting
capture does not silently save or rebase the planner; a successful independent
capture changes generation and requires reviewed refresh before another
generation-bound draft saves. Save-and-continue cancels queued navigation
on failure/unknown, even if a later exact-intent retry succeeds.

Dialogs are labelled, trap focus and restore to an existing invoker, next row
or view heading. Focus first invalid field; provide error associations and
one concise live announcement on acknowledgement. Warn before discarding any
dirty/pending/unknown state. Use the existing native close-guard fail-open
policy for listener/window failures, not a window that cannot close.

Target WCAG AA 4.5:1 text and 3:1 essential controls/focus. Narrator must read
date kind, mode, estimate unknown, focus state, order controls and review reason.
Support actual OS themes/forced colors/reduced motion, 200% text zoom and
keyboard-only navigation. Mocked browser emulation is not native acceptance.

## 12. Architecture

```mermaid
flowchart LR
    UI[React views and independent drafts] --> DTO[Strict typed adapter]
    DTO --> IPC[Main-window Tauri commands]
    IPC --> Worker[Bounded blocking worker]
    Worker --> Domain[Domain and graph validation]
    Domain --> DB[Serialized SQLite transaction]
    DB --> Receipt[Durable operation receipt]
    Worker --> Files[Selected files and app-owned recovery]
```

Extend `model.rs`, `domain.rs`, `query.rs`, `database.rs` and `backup.rs` with
the same ownership boundaries. Extract cohesive planning/review modules when
needed, not a new service, state framework or plugin system. Reuse M2's
blocking worker, serialized connection, exact schema verification, validated
combined snapshots, connection invalidation and operation-outcome machinery.

The frontend owns transient selection/drafts and accessible rendering only.
Rust owns dates, eligibility, warning arithmetic, view membership, progress,
constraints, revisions, signatures and import decisions. A disabled button
does not replace native validation. Native commands never accept arbitrary
SQL, executable instructions, unrestricted paths or frontend-computed totals.

Preserve DELETE rollback journal, `synchronous=FULL`, foreign keys,
3,000 ms busy timeout, strict schema/control validation and explicit commit
acknowledgement. SQLite/device/filesystem durability limits remain documented.
All parsing, hashing, scans and file IO run away from the UI/nonblocking
executor. Background date refresh is read-only, never a scheduler.

## 13. Schema v3

This is the **proposed schema delta**, not an executed migration.
Retain the seven M2 data/control tables and their constraints. Rebuild the
owned `tasks` definition transactionally to retain all existing columns and
checks, then append these declarations and checks:

```sql
work_mode TEXT NOT NULL CHECK(work_mode IN ('active','waiting','someday')),
waiting_reason TEXT,
follow_up_on TEXT,
estimate_minutes INTEGER CHECK(estimate_minutes BETWEEN 1 AND 1440),
last_progress_at TEXT NOT NULL,
last_reviewed_at TEXT,
CHECK(
  (work_mode = 'waiting' AND waiting_reason IS NOT NULL
    AND length(waiting_reason) BETWEEN 1 AND 1000)
  OR
  (work_mode <> 'waiting' AND waiting_reason IS NULL AND follow_up_on IS NULL)
),
CHECK(work_mode <> 'someday' OR status <> 'in_progress')
```

`NULL` remains valid for nullable integer/date fields. Exact date, timestamp,
Unicode and graph validation also runs in Rust; SQL length is not used as a
substitute for canonical Unicode validation. Preserve M2 `sequence`
AUTOINCREMENT and its high-water mark, even when the highest task was removed
by a prior logical Replace.

Add these STRICT tables:

```sql
CREATE TABLE day_plans (
  date TEXT PRIMARY KEY NOT NULL,
  budget_minutes INTEGER CHECK(budget_minutes BETWEEN 0 AND 1440),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)
) STRICT;

CREATE TABLE plan_entries (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  plan_on TEXT NOT NULL REFERENCES day_plans(date) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9007199254740991),
  focus INTEGER NOT NULL CHECK(focus IN (0,1)),
  UNIQUE(plan_on, position)
) STRICT;

CREATE TABLE planning_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  focus_target INTEGER NOT NULL CHECK(focus_target BETWEEN 1 AND 99),
  wip_limit INTEGER CHECK(wip_limit BETWEEN 1 AND 99),
  stale_after_days INTEGER NOT NULL CHECK(stale_after_days BETWEEN 0 AND 3650),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE review_runs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('daily','weekly')),
  anchor_on TEXT NOT NULL,
  step INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','finished','abandoned')),
  request_epoch TEXT NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  CHECK((kind = 'daily' AND step BETWEEN 0 AND 3)
    OR (kind = 'weekly' AND step BETWEEN 0 AND 5)),
  CHECK((state = 'open' AND closed_at IS NULL)
    OR (state <> 'open' AND closed_at IS NOT NULL))
) STRICT;

CREATE TABLE review_marks (
  run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE RESTRICT,
  step INTEGER NOT NULL CHECK(step BETWEEN 0 AND 5),
  entity_kind TEXT NOT NULL CHECK(entity_kind IN ('task','project')),
  entity_id TEXT NOT NULL,
  signature BLOB NOT NULL CHECK(length(signature) = 32),
  outcome TEXT NOT NULL CHECK(outcome IN
    ('keep','clarify','defer','archive','complete','resolve_waiting',
     'activate','plan','progress','review_project')),
  reviewed_at TEXT NOT NULL,
  PRIMARY KEY(run_id, step, entity_kind, entity_id)
) STRICT;

CREATE UNIQUE INDEX review_open_kind ON review_runs(kind) WHERE state = 'open';
CREATE INDEX tasks_mode_progress ON tasks(work_mode, last_progress_at, sequence);
CREATE INDEX tasks_follow_up ON tasks(follow_up_on, sequence);
```

The `UNIQUE(plan_on, position)` index supports plan reads; do not duplicate it
with another identical index. Keep existing project/deadline/tag indexes.
Plan positions are contiguous from zero, verified by the graph validator.
Someday/plan exclusion is a cross-table invariant checked before any commit
and on complete reads/import, not a silently repaired orphan.

Review marks intentionally have no task/project FK: removing a group can
leave an obsolete local checkpoint, which the reader reports/skips as no
longer available. The mark never authorizes a write. Validate its kind, UUID,
run/step compatibility and signature shape. Replace removes marks before
runs. Review history is bounded by keeping only the latest finished/abandoned
run of each kind plus its one open run; prune superseded **local checkpoints**
in the explicit start/finish transaction, never task content/recovery files.

Portable domain data includes tasks, groups, plans and settings. Local
control includes review checkpoints, epoch/generation and receipts. Read and
validate both under one transaction; extend the existing mutation helper to
write the affected domain/control diffs, not a parallel persistence channel.

## 14. Commands

All requests/DTOs use camelCase, explicit nulls and `deny_unknown_fields`.
Use the current main-window check and command allowlist. Reuse `browse_tasks`,
`get_task`, `query_tasks`, `update_task`, `set_task_status`,
`set_task_lifecycle`, taxonomy, receipt and backup commands; extend their
strict DTOs coherently. Keep `create_task_v2`'s title-only input contract.
New field defaults are native, never inferred by old clients.

### Common mutation and version contracts

```typescript
type MutationContext = { operationId: UUID; requestEpoch: UUID };
type SnapshotGuard = { expectedGeneration: SafePositiveInteger };
type PlanGuard = { date: DateOnly; expectedRevision: SafePositiveInteger | null };
type ReviewGuard = { runId: UUID; expectedRevision: SafePositiveInteger };
type PlanVector = {
  date: DateOnly;
  budgetMinutes: number | null;
  entries: { taskId: UUID; focus: boolean }[];
};
type ReviewedMove = { taskId: UUID; fromDate: DateOnly; toDate: DateOnly };
type ReviewedActivation = { taskId: UUID; expectedTaskRevision: SafePositiveInteger };
```

These are design aliases, not unsafe TypeScript casts. The implementation
must use actual validators for UUID/date/counter/field values.
`expectedRevision:null` means "this plan does not exist", never "ignore its
revision". Existing `expectedCatalogGeneration` on `update_task` retains
its current **whole dataset** meaning; it is not weakened to taxonomy-only.

| Command | Request / native result |
|---|---|
| `get_planning_overview` | `{date, section, query, filters, cursor}` -> common snapshot, plan header, complete compact entry vector, paged section summaries, whole-plan capacity/focus, global WIP and attention totals. `section` is `ready`, `waiting`, `completed`, `unavailable`, `carryovers`, `deadlines` or `followups`. |
| `get_day_plan` | `{date}` -> common snapshot, header or virtual empty, full compact entries and authoritative totals. No read creates a plan. |
| `preview_day_plan` | `{date,requestEpoch,expectedGeneration,change}` -> same-snapshot settings/WIP, validated draft capacity and affected source/target capacities. `change` has the same guards/vectors/moves/activations as Save. Read-only: no plan, activation, revision or receipt is persisted. |
| `save_day_plan` | Context + generation + exact guards/vectors for every touched date + reviewed moves + reviewed Someday activations -> plan effect listing all resulting plan revisions and activated task revisions. Untouched dates cannot change. |
| `set_task_work_mode` | Context + generation + task ID/revision + requested mode/reason/follow-up + exact `confirmStopWork`/`confirmUnplan` and affected plan guard when needed -> one composite task/plan effect. False/missing consent rejects, even if a frontend preselects Todo. |
| `mark_task_progress` | Context + generation + task ID/revision -> task effect; live open active/waiting only. |
| `save_planning_settings` | Context + generation + settings expected revision + all three settings -> settings effect. |
| `start_review` | Context + generation + `kind`, native-validated requested anchor date, optional prior open-run guard and `confirmRestart` -> new run effect. Cannot silently abandon a run. |
| `get_review` | `{runId, step, query, cursor}` -> common snapshot, run, exact total/reviewed/remaining counts, paged candidate reasons and current signatures/versions. Read-only even when inspecting another step. |
| `advance_review` | Context + generation + review guard + target step -> persisted checkpoint effect; after draft guard only. |
| `apply_review_action` | Context + generation + review guard + current item signature + a strict tagged ordinary action payload -> shared domain operation plus post-action mark/run revision in one transaction. |
| `finish_review` | Context + generation + review guard + `confirmRemaining` -> finished run effect with exact current remaining counts. Pending/unknown mutations cannot be bypassed. |

`apply_review_action.action` is a discriminated union, not an arbitrary command
name: `keep`, `clarify` (full validated editor payload), `defer` (explicit plan,
Someday or waiting-follow-up choice), `archive`, `complete` (checklist consent),
`resolve_waiting`, `activate`, `plan`, `progress`, `review_project`. Each
variant delegates to the same native domain helper and preconditions used
outside review. Clarify/plan submit only after ordinary editor/planner Save.
The run's persisted step must match the action's step.

`save_day_plan` validates that the supplied vectors are complete for all
touched dates, that each move is declared exactly once, and that omitted
source removal is not inferred. Adding a currently assigned ID without its
source guard/vector rejects. No request can smuggle an activation, unplan or
task status change through an entry list. No-ops do not increment entity or
dataset counters; an exact no-op acknowledgement is still receipted.

Extend `MutationAck.effect` with discriminated `plan`, `settings`, `review`
and `task_plan` variants. Include changed entity IDs/revisions and date keys,
never full task content in diagnostics. Receipt lookup returns original
acknowledgements; refetch canonical state before rendering current results.
Frontend response validation covers every new variant, total and projection.

## 15. Transactions and concurrency

Reuse the existing one-in-flight mutation gate and normalized-intent SHA-256
receipt protocol. In a serialized `BEGIN IMMEDIATE` transaction:

1. Validate the boundary and normalized request shape. Lookup the exact
   `(requestEpoch, operationId)` receipt before current revision checks.
   Matching hash replays the original result; mismatched hash conflicts.
2. Reject unsettled other intent, wrong epoch, changed generation or any
   task/plan/settings/run guard. Current source and target both matter.
3. Build the complete candidate graph plus review-control diff. Validate
   modes, eligibility, references, unique assignments, exact plan vectors,
   consent, contiguous ordering and resource/counter bounds.
4. Compute semantic diffs. Increment each affected task/plan/settings/run
   revision once; a task revision changes for task fields, **not** independent
   plan reorder/link edits. Global generation guards projected plan fields.
5. Apply task/plan/checkpoint/control writes and one generation increment
   for any real persistent change, including local checkpoint changes.
   Persist the exact effect and request hash in the same transaction.
6. Commit, then acknowledge. On failure preserve exact intent and use the
   inherited known-not-committed versus uncertain outcome classification.

Remove/reinsert affected entry vectors within the transaction to avoid
temporary uniqueness collisions during reorder/moves. Never delete an
unrelated plan or use replacement SQL that cascades away tasks.
Changes to an estimate update the task once and generation once; derived
capacity changes do not fabricate a plan revision. The generation guard
still invalidates stale planner/import previews.

Review-only timestamp changes increment task revision as a real field edit,
but do not change the semantic signature solely because of that bookkeeping.
An acknowledged task action and its review mark can never disagree after
restart. Receipt replay must precede run closed/step checks as well.

Known failures keep editable drafts. Uncertainty freezes the normalized
intent and read-only draft and permits only status/exact-intent retry.
Closing unresolved state has the existing explicit warning; reopening loses
memory-only drafts, not acknowledged data. Durable import/recovery manifests
remain the mechanism for reconciling imports, not a promise that ordinary
unsaved drafts survive a crash.

## 16. Migration and recovery

M3 startup recognizes exact schemas v1, v2 and v3. Unknown/custom/newer
schemas fail closed. Do not merely test `user_version` or column existence.
For an existing v2 database:

1. Verify exact owned SQL, data/control invariants, foreign keys and integrity.
   Read all rows, receipts and capture sequence high-water under a consistent
   snapshot. Do not treat a malformed receipt as disposable metadata.
2. Create an app-owned SQLite backup-API snapshot under `backups/pre-migration`.
   Flush, reopen, compare full data/control/high-water and verify schema/hash.
   Publish atomically. Failure blocks migration; no skip-backup switch.
3. In one transaction, recheck that the source matches the preserved
   snapshot; rebuild owned tables/indexes as needed, retaining child links,
   task order, epoch, generation and **byte-exact legacy receipt fields**.
4. Set old tasks to active, no blocker/follow-up/estimate/review time, no
   plan entries. Set `lastProgressAt = completedAt` for Done, otherwise
   `createdAt`. Do not claim old cosmetic updates were meaningful progress.
   Initialize settings to 3/3/7 with revision 1 and native timestamp.
5. Create no date plans or review runs. Validate the complete resulting graph,
   high-water and controls; set `user_version=3`; commit; reopen and verify.

Keep foreign-key enforcement on throughout. For the v2 task-table rebuild,
preserve the validated `task_tags`/`subtasks` rows, drop those owned referencing
tables inside the transaction, rebuild tasks with new columns before its
table-level checks, recreate the exact child tables/indexes, and restore the
preserved rows and sequence high-water. Groups and receipt rows need not be
rewritten. A failed step rolls back this entire operation; never disable
foreign keys outside the transaction or leave a committed childless dataset.

No old task/group revision or generic update time changes merely for
defaults. Retain existing dataset epoch/generation because old user data has
not been replaced. On first M3 review explain **Earlier progress history was
not recorded; existing tasks use creation/completion dates**. This is a
migration disclosure, not a reason to suppress genuinely old work.

Support v1 upgrades through the recognized existing v1 conversion followed
by the v3 transformation in a single guarded upgrade transaction, preserving
the original v1 backup and seeded capture receipts. Do not commit an
unrecoverable intermediate step or overwrite any existing recovery copy.
Fresh empty storage creates exact v3 directly. Reopening v3 is idempotent.

Keep legacy receipt deserialization for original M2 effect shapes. Existing
capture request hashes stay compatible. An old extended-command payload is
accepted only through a **receipt-only legacy decoder**: normalize/hash its
original M2 shape and replay an existing exact receipt; if none exists,
reject `REQUEST_VERSION_UNSUPPORTED`, never write defaults over M3 fields.
The new frontend sends complete M3 payloads. `get_operation_status` can
always expose the historical acknowledgement with its current-epoch context.

Recovery listing must distinguish v1/v2 SQLite snapshots and v1/v2 JSON
copies. Preview an old snapshot read-only through its recognized conversion;
never mutate the original copy. Compatible rollback requires closing Cue,
preserving the displaced complete data directory/sidecars, and using the
matching backup with the older app. Do not change `user_version` to downgrade.
Normal-use, development and acceptance roots remain separate.

## 17. Portability

### Portable backup v2

The root remains exactly `format`, `formatVersion`, `exportedAt`, `source`,
`data`; `format="cue.backup"` and `formatVersion=2`. Current M3 exports
`source.schemaVersion=3`; source schema is informational, not a substitute
for the portable format version. Known portable shapes can be read regardless
of a higher informational source schema number.

`data` has exactly `projects`, `tags`, `tasks`, `dayPlans`, `planningSettings`.
Groups keep v1 shape. Tasks add the six stored fields in Domain, not the
derived `plannedOn`/`planRevision`. Day plans include empty and past dates,
all reservations (including completed/archived/Trash), budget, entry order/
focus, creation/update time and revision. Settings include values and
metadata. No receipts, device paths, query tokens, dataset epoch/generation,
review runs/marks or drafts are exported. Portable `lastReviewedAt` remains
included; excluded review checkpoints contain no user-authored notes.

Structural contract: [cue-backup-v2.schema.json](cue-backup-v2.schema.json).
Canonical-text, exact integral number parsing, UUID uniqueness, Gregorian/
timestamp validity, complete references and lifecycle invariants remain
native requirements. Additionally reject duplicate day dates, repeated task
assignments across dates, Someday entries, inconsistent completion/checklist,
and missing settings. Reject the whole file, never skip/repair an item.

Keep the strict UTF-8 optional-BOM, duplicate-key, 25 MiB actual-byte and
depth-32 limits. Unknown keys and unsupported versions reject. Structural
JSON Schema alone cannot validate a graph or reject duplicate JSON keys
that a generic parser has already lost.

Export consistent native snapshots through the existing Save dialog and
atomic verified publication. Import selection is immutable parsed bytes,
not a path reread later. Preview identity binds format/conversion provenance,
bytes digest, resolutions, mode and current epoch/generation. Every relevant
mutation invalidates it; selection/preview/cancel changes nothing.

### Reading v1 without erasing M3 data

Retain format provenance/presence explicitly rather than converting absent
fields into indistinguishable explicit nulls.

| Operation | Behavior |
|---|---|
| v1 Merge, new task | Use converted active/null defaults; derive progress from completion or creation; no plan. |
| v1 Merge, existing ID, Keep local | Keep the entire current task and plan. |
| v1 Merge, existing ID, Use backup | Apply v1 fields only; retain current work mode/blocker/follow-up/estimate/progress/review fields and plan. Revalidate combinations. An incoming In progress plus local Someday needs an explicit activation or different task choice; do not silently activate it. |
| v1 Merge, plans/settings | They are absent, not empty/reset requests: retain all local plans/settings. Show any derived capacity/eligibility consequences of chosen task changes. |
| v1 Replace | Replace tasks/groups with converted data, clear all plans, reset planning settings to 3/3/7 and clear local review checkpoints. Preview explicitly says the old file has no planning/Waiting/Someday metadata and shows reset counts before exact REPLACE. |

For v1 task conflict comparison, compare only supplied v1 semantics; omitted
M3 fields do not themselves manufacture conflicts or become deletion intent.
If the chosen final graph is invalid, Apply stays disabled until the explicit
compatibility/assignment choice is valid. No bypass or partial import.

### v2 Merge algorithm

1. Validate the entire incoming graph independently, then resolve existing
   M2 taxonomy identity/name collisions before task comparisons.
2. Compare tasks by M2 semantic rules plus all new stored fields; revisions,
   generic update times and foreign capture order do not choose winners.
   Keep local/Use backup remains a whole-task decision for v2. Preserve
   absent local tasks/groups.
3. Match plans by **calendar date**, not UUID or creation timestamp. An
   absent incoming date preserves the local plan; an explicit empty incoming
   plan can conflict. Compare budget and ordered task/focus entries, ignoring
   plan revision/created/update metadata for equality. Show local/incoming
   vectors and capacity; choose Keep local, Use backup or explicitly edit
   the resulting plan. Never silently union/reorder two intentions.
4. Validate cross-date assignment and mode constraints against the selected
   tasks and plans. For duplicate assignment show **Keep on A**, **Keep on B**
   or **Unplan**, with the losing entry removals listed. For Someday plus
   assignment show **Keep Someday and remove reservation**, **Activate and
   keep reservation**, or return to the earlier task/plan choices. These
   are explicit resolutions, not automatic cleanup.
5. Compare settings values as one singleton. Equal values are unchanged;
   differing values require **Keep local settings** or **Use backup settings**.
   Plan budgets are per-date data, never inferred from these preferences.
6. Revalidate the entire proposed final graph and recompute all counts,
   capacity effects and unavailable reservations. Any changed choice revokes
   the old plan/approval. No unresolved conflict yields an applicable preview.
7. Publish/verify the complete pre-import **v2** recovery copy and manifest.
   In one guarded transaction apply domain changes and receipt; retain the
   epoch for Merge, increment generation once for a real change and safely
   invalidate changed review marks. No partial task/plan application.

Existing tasks retain local capture order. **Use backup** adopts the selected
task content and creation time, then assigns the next local revision and
native update time, exactly as M2 does; **Keep local** leaves it unchanged.
Existing groups retain local creation metadata and receive the next local
revision/time when the explicitly chosen name changes. Existing plans keep
local creation time and receive one new local revision/update time when
contents change. New date plans retain incoming portable metadata. Settings
changes receive one local revision/time. New tasks preserve portable metadata
apart from being appended in incoming relative capture order.

Preview adds `plans {added, updated, unchanged, keptLocal}`, assignment
`{added, moved, removed, focusChanged}`, `settingsChanged`, and before/after
reservation/unknown-effort counts to existing task/group/lifecycle counts.
Moves are classified per task, not shown as two unrelated created tasks.
Focus changes can coexist with moves and are labelled separately.

### Replace, recovery and limits

v2 Replace adopts the entire valid domain graph, including plan/settings
metadata and empty plans, in a single logical transaction. New epoch; retain
local operation receipts; clear review marks/runs; invalidate all drafts,
query tokens and old compatibility approvals. Exact `REPLACE` belongs to the
particular applicable preview, including an empty backup. No live file swap.

M2's verified recovery-copy/manifest, durable outcome reconciliation,
atomic publication and safe failure rules remain mandatory. No bypass when
the current graph exceeds 25 MiB; preserve the whole closed-app data
directory/sidecars through the documented offline route. Existing recovery
copies are never automatically deleted. Database, exports, blockers and
recovery remain plaintext; no encryption/sync claim.

## 18. Errors and containment

Preserve `AppError`'s stable code, diagnostic ID, typed safe details and
`writeOutcome` (`notApplicable`, `notCommitted`, `unknown`). Add native and
frontend error mappings together so an expected failure cannot accidentally
become an unknown transport error.

| Family | Proposed codes / user recovery |
|---|---|
| Fields | `WAITING_REASON_REQUIRED`, `WAITING_REASON_INVALID`, `ESTIMATE_INVALID`, `CAPACITY_INVALID`, `PLANNING_SETTINGS_INVALID`; focus field, preserve draft. |
| Graph/consent | `PLAN_ENTRY_DUPLICATE`, `PLAN_TASK_UNAVAILABLE`, `PLAN_SOURCE_REQUIRED`, `SOMEDAY_PLAN_CONFLICT`, `WORK_MODE_CONFIRMATION_REQUIRED`; show the exact reviewed consequence, do not silently normalize it away. |
| Concurrency | `PLAN_CONFLICT`, `SETTINGS_CONFLICT`, `REVIEW_CONFLICT`, `REVIEW_CANDIDATE_CHANGED`, plus existing epoch/generation/revision errors; refresh/compare/reapply. |
| Compatibility | `REQUEST_VERSION_UNSUPPORTED`, existing backup too-new/invalid/graph errors; use current app or compatible input, not loss-prone defaults. |
| Resource/storage | Existing counter exhaustion, busy, disk, read-only, corruption, recovery/publication, stale-query/import and unknown-intent errors; preserve data. |

New IPC commands require only exact application permissions. Keep main-window
authority, production CSP and existing narrow native file dialogs. No remote
font/script, provider, analytics, reminder permission or generic filesystem
plugin. Logs remain allowlisted codes/IDs/timings, never task titles, blocking
reasons, notes, raw payloads, SQL or user paths. Render all task/file content
literally; it cannot change commands or permissions.

## 19. Performance and evidence

Acceptance baseline remains optimized bundled Windows 11 **x64**, SSD,
at least 8 GB RAM. Record CPU/RAM/OS/architecture/toolchain/build revision,
serialized bytes, dataset shape, raw samples and instrumentation overhead.
ARM64 is supplementary evidence, not x64 substitution.

| Workload | Target / measurement |
|---|---|
| Initial Today/Waiting/review view | First usable page and exact summaries <= 1 second after storage initialization at 1,000 tasks. |
| Capture/edit/status/plan/settings/review action | p95 <= 300 ms from trusted input intent through commit acknowledgement and canonical usable render; 100 samples after five warm-ups per action class. |
| Search/filter/review category at 10,000 tasks | p95 <= 300 ms from submitted query to first usable result; exclude only the documented 150 ms debounce. |
| Export/import complete 10,000-task graph | Each <= 15 seconds using a deterministic supported-size fixture; keep actual bytes below 25 MiB, never truncate plans/tasks. |
| Lock/long operation | Pending feedback visible within 100 ms; window continues painting/safe reading/navigation; SQLite lock wait bounded at 3,000 ms. |

Extend M2's fixture: titles <=120 scalars, notes <=256 scalars, two checklist
items/two tags per task, mixed modes/lifecycle/known and unknown estimates,
100 date plans including empty and 1,001-entry plans, valid unique assignments,
and daily/weekly checkpoints. Keep total serialized size recorded. Also
exercise a task collection larger than a page and a day plan larger than a
page, not merely 10,000 unplanned tasks.

Use existing Vitest/React Testing Library and file-backed Rust/crash tests;
extend native acceptance in a distinct **Cue (Acceptance M3)** identity and
target/output root. Verify compiled identity before launch/preparation.
Normal-use and previous M1/M2 data/evidence are never fixtures. Do not add
production fault-injection APIs or install system prerequisites implicitly.

The acceptance register defines exact threshold/boundary/concurrency tests.
Narrator, actual OS theme/forced-color/reduced-motion, zoom/minimum-window,
resume and inherited single-instance checks require real native evidence.
Do not repeat build counts as a substitute for observed behavior.

## 20. Implementation handoff and design coverage

These slices describe the implementation boundaries and their observable exits:

| Slice | Scope / dependency / observable exit |
|---|---|
| A | Schema v3, strict domain, v2/v1 verified migration, receipt compatibility. Existing M2 journeys and migration/reopen preservation pass first. |
| B | Work modes, effort, progress, settings and exact Waiting/Someday/WIP predicates on A; real offline edit/restart and explicit transition consent. |
| C | Plan aggregate, atomic moves, full-day capacity, focus and Today/Carryovers on A+B; all plan states and failure/retry paths preserve exact intent. |
| D | Daily/weekly review, project-next-action/stale derivation and durable local resume on B+C; action/checkpoint atomicity and changed-candidate handling. |
| E | Backup v2 plus explicit v1/v2 conversion/conflicts/recovery on A-D. Do not ship persistent M3 data without complete portable roundtrip coverage. |
| F | Accessible integrated UI, isolated native acceptance, performance and actual implementation/evidence docs across A-E; inherited gaps remain explicitly gated. |

Keep the normal app working at each checkpoint. Implementation may refactor
cohesive helpers but must not shrink the specified scope or change behavioral
defaults silently. Revise the design if evidence requires a material change.

| Design area | Complete specification |
|---|---|
| Scope, confirmed decisions, 48 requirements, 36 scenarios | Requirements companion |
| Dates, models, lifecycle, estimates, WIP and stale semantics | Sections 1-7 |
| Review steps/actions/resume/project logic | Section 8 |
| Screens, copy, critical states, keyboard and visual behavior | Sections 9-11; interactive reference |
| Native ownership, storage, strict DTOs, transactions and errors | Sections 12-15 and 18 |
| Migration, legacy receipt/recovery compatibility | Section 16 |
| Portable structure, old-format conversion, merge and replace | Section 17; JSON Schema companion |
| Native performance, isolation, implementation sequence and evidence | Sections 19-20 |

### As-built integration notes

The [IPC contract](../src-tauri/ipc-contract.json), version 3, records the
exact wire fields. Context fields are flat inside `{request:{...}}`; frontend
intent objects are flattened by the adapter rather than sent verbatim.

The implemented native `preview_day_plan` keeps draft validation, arithmetic
and move consequences in the same domain path as Save. It never writes; Save
still checks current generation and all affected guards. A stale preview
cannot authorize a stale save. Complete entry vectors survive display paging.

`get_review` includes its anchor-date saved `PlanningSnapshot` from the
**same** database snapshot. It also reports distinct remaining/acknowledged
entity-kind/ID pairs, not sums of overlapping category totals. This avoids
mixed-generation review/planning summaries or inflated finish counts.

Import acknowledgements deliberately retain the original durable M2
`kind:import` shape. Additional planning/settings/assignment effects belong
to the immutable preview and canonical post-commit reads, not retroactively
rewritten receipts. Previewing a preserved schema-v1/v2 SQLite copy produces
a bounded legacy portable-v1 selection; its original file bytes and provenance
remain intact.

Second review pass clarifications. A planner opened from a review candidate
may change that task (for example its estimate), so **Save plan** re-reads the
review page at the planner's own epoch/generation and acknowledges the
candidate's *current* revision and signature in the same single mutation. If
the candidate or run is gone, or the generation moved, nothing is saved and the
draft stays open with a specific message. A plan-conflict preview carries
`titles` (task id to title for both vectors) so Planner and Backup show task
names, capacity and ordering differences rather than ids or JSON. Confirmation
dialogs return focus to their invoker (falling back to the page heading, never
the capture field). If a running save or reload has briefly disabled the
invoker, focus is returned as soon as it is usable again, for at most ten
seconds and only while nothing else holds focus (pointer or keyboard input
cancels the return; the heading is the fallback). Keyboard reorder/remove/add in
the planner keeps focus on the acted row and announces the new position,
including a row moved past the 100-row display window; a review action
announces the remaining count and focuses the next candidate; and a
window-focus refresh that briefly freezes controls restores the previously
focused control without ever taking focus from one the user moved to.

These are implementation clarifications, not scope reductions. Source/UI,
file-backed tests and isolated native observations are mapped separately in
the [acceptance register](milestone-3-acceptance.md).

Third pass (ARM64 closure) clarifications. Storage keeps one *validated
dataset* in memory between serialized mutations (section 15's single worker
is unchanged). It is reused only while the epoch, generation and SQLite
`PRAGMA data_version` all match the values recorded at the end of this
process's own last commit; a foreign commit, any storage error or a Replace
discards it, so a read never returns anything but the committed database. A
mutation validates only what it touched against that dataset and rewrites only
the plan rows it changed (unchanged entries keep their rows), while the
whole-graph validator still runs on every other path and, in test builds, after
every commit to assert that both agree. Observable behavior, receipts and
guards are unchanged; this removed the per-action whole-graph re-read and
re-validation that cost seconds at 10,000 tasks. New date plans are inserted in
date order so the retained dataset equals a fresh `ORDER BY date` read.
In the UI, a known-not-committed stale-intent rejection (`REVISION_CONFLICT`,
`CATALOG_CHANGED`, `STALE_DATASET`, `STALE_IMPORT`, `PLAN_CONFLICT`,
`SETTINGS_CONFLICT`, `REVIEW_CONFLICT`, `REVIEW_CANDIDATE_CHANGED`,
`REVIEW_REMAINING_CONFIRMATION_REQUIRED`) leaves **Retry same operation**
disabled, because resending the identical intent can only fail again; the
draft is kept and the user reviews a fresh comparison (S10). An unknown
outcome still offers the same-ID retry. A Planner conflict raised while a
draft is dirty is announced in the live region, and **Ctrl+S** or Enter in the
draft form while conflicted moves focus to the conflict heading (Save stays
disabled) instead of failing silently, so the comparison is a few keystrokes
away rather than behind the whole picker. After a review action the review
re-reads itself once, except when the acknowledgement advanced the generation
(then the shell's generation refresh already reloads it).

**M3 design baseline is complete for the selected scope.** No application
acceptance is implied by design completeness. The implementation and its
remaining gates are recorded separately. The prototype is a design
aid, not storage, a migration implementation, a real file picker, a tested
concurrency engine or evidence that any Windows release gate has passed.
