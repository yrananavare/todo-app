# Cue - UI audit (functionality and design)

Phase 1 of [`modernize-cue-ui.prompt.md`](../.github/prompts/modernize-cue-ui.prompt.md).
Baseline: commit `7e4ad02` (M3 as built), 8 December 2026. This audit changes no production
code. Findings that drive the redesign are in sections 5-6; the redesign itself is in
[`ui-modernization.md`](ui-modernization.md).

## 1. Summary

Cue's engine and its honesty are strong: every flow in the M3 scope works, writes are truthful and
guarded, text handling is careful, and light/dark/forced-colors/reduced-motion are supported.
The weakness is **presentation**. Every screen is a stack of labelled inputs and full sentences with
one 44 px outlined button style, no icons, chips, meters, grouping or visual hierarchy. The
task list, the part users live in, is buried under forms and reads like a database dump.

- **No blocking functional defect** was found. Findings are presentation, information
  architecture, one Level A accessibility mismatch (F06) and maintainability debt.
- **Strengths to keep**: AA contrast everywhere (section 7), truthful copy, keyboard/focus
  management, IME/bidi handling, independent drafts and guards, and a 184-test safety net.

## 2. Evidence and limits

| Source | Result |
|---|---|
| Baseline run (PowerShell, `npm.cmd`) | `typecheck` pass; Vitest 12 files / 184 tests pass; `npm run build` pass |
| Bundle | JS 408,356 B (118.85 kB gzip); CSS 18,105 B (4.90 kB gzip); `index.html` 443 B |
| Static review | `src/App.tsx` 882 lines; `src/components/` 12 files; `src/styles.css` 193 lines / 12,964 B |
| Test contract | Tests query by role, label and text (App 218 role + 65 label + 33 text queries, one `querySelector`); the native harness uses ~40 class/id selectors |
| Prior native evidence | M3 acceptance register (A = automated, N = native). Open: T30 manual a11y/IME/zoom, T31 x64 performance, T13/T18/T29 partial |
| Native screenshots | Appendix B (isolated `local.cue.desktop.uipreview` identity; no user data touched) |
| Not exercised | Narrator, real IME, OS midnight/DST, x64 timings, native file dialogs |

## 3. Functionality inventory (1A)

Verdict key: **OK** works as specified; **OK+** works, with the friction noted. Evidence is the
jsdom suite unless an M3 register ID (native) is given.

| ID | Capability | Entry points | IPC command(s) | Evidence | Verdict and friction |
|---|---|---|---|---|---|
| F01 | Title-only capture to Inbox | `.capture` form on every screen; Ctrl+N | `create_task_v2` | App.test x9 (normalize, IME, paste, duplicate gate, retry); title.test; M3-R01/02 | OK+. Label, input, button, counter and two helper lines render above every screen (`App.tsx:681-699`) |
| F02 | Views and counts | Sidebar: Today, Inbox, All, Upcoming, Waiting, Someday, Completed, Archived, Trash, Projects, per project | `browse_tasks` | App.test (view/scope tests); M3-R18 | OK+. Flat list, no grouping or icons (`App.tsx:617-632`) |
| F03 | Search (title and notes, debounced 150 ms, Enter immediate) | `#task-search`; Ctrl+F | `browse_tasks` | App.test "debounces scoped search" | OK+. Three buttons (Search, Clear search, Search all tasks) for one field |
| F04 | Filters and sort | Work mode, planned date, follow-up, status, importance, project, tags, deadline, sort | `browse_tasks` | App.test x10; m2.test | OK+. 6-9 controls always expanded plus two Clear buttons (`App.tsx:715-773`). View-specific rules in `changeQuery` are correct |
| F05 | Complete pagination | "Load N more (M remaining)", 100-row cursors | `browse_tasks` | App.test; M3-R19 (10,000 tasks) | OK |
| F06 | Complete / reopen from a row | Row control | `set_task_status` | App.test (consent flows) | OK+. **Done** rows show visible text "Done" but the accessible name is "Reopen <title>" (`App.tsx:792-793`): WCAG 2.5.3 Label in Name (Level A) mismatch |
| F07 | Task editor | Row title button; side-by-side at 1100 px or wider | `get_task`, `update_task` | App.test x15; M3-R02 | OK+. One long form, typed `YYYY-MM-DD` inputs, many helper paragraphs |
| F08 | Conflict compare and reapply | "Review conflict" region | `get_task`, `update_task` | App.test (stale revision) | OK+. Compares two `JSON.stringify` blobs (`TaskEditor.tsx:105-109`) |
| F09 | Archive / unarchive / Trash / restore / Undo | Editor, row Restore/Archive, Undo banner | `set_task_lifecycle` | App.test; M3-R16 | OK |
| F10 | Work modes: Waiting, Someday, consent | Editor "Work mode"; row actions | `set_task_work_mode`, `update_task` | M3.test; M3-R13/15 | OK+. Row actions are text buttons under three meta lines |
| F11 | Mark progress | Editor; review | `mark_task_progress`, `apply_review_action` | M3.test (review path); no direct editor test | OK. Add a focused editor test if touched |
| F12 | Projects and tags | Manage groups; Projects screen; sidebar | `save_project`, `save_tag`, `remove_project`, `remove_tag` | Groups.test; App.test | OK+. Projects screen only repeats the sidebar list with counts |
| F13 | Today (plan, sections, attention lists) | Sidebar Today | `get_planning_overview`, `get_day_plan` | M3.test; M3-R17 | OK+. Capacity/focus/WIP are sentences; seven section toggles (`Planning.tsx:15-24, 96`) |
| F14 | Plan day (draft, budget, focus, reorder, picker, moves) | Today; row actions; editor | `get_day_plan`, `preview_day_plan`, `save_day_plan` | M3.test x14; M3-R04/05 | OK+. Heaviest screen: nine or more stacked sections, four buttons per entry (`Planning.tsx:376-513`) |
| F15 | Planning settings | Sidebar | `save_planning_settings` | M3.test; M3-R27 | OK |
| F16 | Daily / weekly review with resume | Sidebar | `start_review`, `get_review`, `advance_review`, `apply_review_action`, `finish_review` | M3.test x8; M3-R20/21/26 (T13 partial) | OK+. Up to eleven buttons per candidate row (`Review.tsx:186-215`) |
| F17 | Backup export | Backup & restore | `export_backup` | Backup.test; M3-R33 | OK |
| F18 | Import / restore (Merge, Replace, conflicts, recovery copies) | Backup & restore | `choose_import_file`, `preview_import`, `apply_import`, `cancel_import`, `list_recovery_copies`, `preview_recovery_copy` | Backup.test x14; M3-R35-37 | OK+. Correct but a dense run of fieldsets and buttons |
| F19 | Operation receipts and unknown outcome | Notice: Check operation, Retry same operation | `get_operation_status` | App.test x8 | OK. Notice copy is long |
| F20 | Close guard | Window close | `windowApi.onClose` | App.test | OK. `CloseGuard.tsx` is unreferenced dead code |
| F21 | Date rollover refresh | 60 s timer, focus, visibility | `browse_tasks` | M3-R28 partial | OK in logic; real OS midnight/DST journey is an open gate |
| F22 | Shortcuts | Ctrl+N / F / S, Escape | none | App.test | OK. Discoverable only from the page footer text |
| F23 | Dirty / navigation guards | `navigate()` | none | App.test x6 | OK |

## 4. Design audit (1B)

Rating: **Good**, **Needs work**, **Poor**. Evidence is file:line from the baseline.

| Area | Rating | Evidence and notes |
|---|---|---|
| Visual identity and tokens | Needs work | One green accent plus error/warning; no success/info, selected, hover-surface or elevation tokens (`styles.css:3-23`). Colour is tokenized (77 `var(--*)` uses) |
| Typography | Needs work | Eight literal sizes (12, 13, 14, 16, 18, 20, 22, 32 px; 28 declarations), no scale, weights 500-650 used ad hoc (`styles.css`) |
| Spacing and density | Poor | 19 distinct spacing literals incl. off-grid 5, 9, 11, 14 px; four radii (4, 8, 10, 12) vs. the documented 8/12; every button 44 px tall (`styles.css:25-35`) |
| Navigation / IA | Needs work | One flat list of Today + 8 views + Projects + a button per project, then a second list mixing reviews, settings, groups and backup; `aria-label="Data management"` also covers the reviews (`App.tsx:617-632`) |
| Capture | Needs work | Always-expanded form with label, counter and two helper lines on every screen, including Backup and Plan day (`App.tsx:681-699`). Behavior is excellent; footprint is not |
| Task-row anatomy | Poor | Text "Complete/Done" button, title text button, up to three muted 14 px meta lines with `Work mode: active` and `Estimate unknown` on every row, ISO dates, no chips, no priority or state encoding (`App.tsx:784-810`) |
| Search and filtering | Poor | Search plus three buttons, 6-9 always-open controls, tags fieldset, "Clear search and filters", "Clear filters", "Refresh" (`App.tsx:702-773`) |
| Editor and forms | Poor | One long single column, typed ISO dates, five helper paragraphs, raw JSON conflict view, below 1100 px the editor replaces the list (`TaskEditor.tsx:91-232`, `styles.css:155-158`) |
| Today and planning | Poor | Prose summaries instead of meters; focus pick is bold text; planner stacks date form, notices, summary, preview, list, picker (`Planning.tsx:15-24, 376-513`) |
| Reviews | Needs work | Stepper labels carry counts ("1. Carryovers (3 remaining / 5 total)"); candidate rows pile up buttons (`Review.tsx:159-215`) |
| Feedback, status, errors | Needs work | One text status line reserves 24 px even when empty (`styles.css:57`); notices are good but all look alike; no success/info variants |
| Empty and loading states | Needs work | Loading is plain text; empty state is a single heading without a next action (`App.tsx:781`) |
| Motion | Needs work | None, other than the global reduced-motion guard (`styles.css:183`). Not a problem; there is simply no feedback of completion |
| Responsive behavior | Needs work | Works down to 320 px. Sidebar becomes a wrapping row of buttons below 700 px; the open editor hides the list below 1100 px with no row context |
| Accessibility | Good | AA contrast, forced-colors rules, reduced motion, focus restore, live regions, labelled reorder controls. One Level A defect (F06). Raw ISO timestamp is exposed to screen readers on every row (`App.tsx:809`) |
| Copy and tone | Good | Truthful, consequence-first. Volume is the issue: too much of it is always visible |
| CSS and component architecture | Needs work | One global stylesheet with element selectors, `.task-meta` defined twice (`styles.css:65, 130`), unused `.app-body` and `.task-count`, `App.tsx` mixes state machine and 450 lines of markup, `TaskList.tsx` and `CloseGuard.tsx` unreferenced |

## 5. Modern-capability gap analysis (1C)

Class **A** = design only (presentation or interaction over existing data and commands), **B** =
needs a new IPC command, domain change or persisted UI preference (not built without approval),
**C** = excluded by requirements section 2.

| Gap | Class | Notes |
|---|---|---|
| Type scale, spacing tokens, icon set, chips, meters, elevation | A | Foundation work |
| Grouped, collapsible icon navigation | A | Keep the `aria-current` and `.sidebar nav button` contracts |
| Compact capture bar on every screen | A | D01 holds: title-only, Inbox only |
| Row chips, relative dates, completion circle, hover/focus quick actions | A | Existing commands only; relative text derives from `page.localDate` |
| Filter panel with active-filter chips | A | All query rules in `changeQuery` preserved |
| Date picker affordance | A | Typed `YYYY-MM-DD` keeps working; date-only semantics unchanged |
| Detail pane sections, human-readable conflict comparison | A | Raw JSON stays behind a disclosure |
| Capacity/WIP/checklist meters | A | `<meter>`/segmented bar with text equivalents |
| Skeletons, empty states with one next action | A | Skeletons never imply "empty" |
| Ctrl+K command palette | A | Navigation through `navigate()`; new in-app shortcut only. Candidate, not required |
| Shortcut cheat-sheet | A | Replaces the footer hint |
| Drag reordering in Plan day | A | Only with the existing Move up/Move down alternative. Candidate |
| Board view by status or work mode | A with care | Needs per-column queries and honest totals. Recommend, do not build in this pass |
| Manual theme or density override | B | Persisted UI preference |
| Saved views / custom filters | B | Persisted preference or domain change |
| Quick-add syntax (`#project`, dates) | B | Capture is title-only by D01; parsing changes capture semantics |
| Inline title/priority edits from a row | B | Summary rows lack notes and checklist; needs a partial-update command |
| Bulk select and actions | B | Needs a batch command to avoid partial failure |
| Recurring tasks, reminders/notifications, time tracking/timers, calendar or time-block scheduling | C | Excluded |
| Sync, collaboration, integrations/import from other apps, AI | C | Excluded |
| Productivity scores, streaks, quotas, dashboards | C | Excluded (U12, D13) |
| Custom window chrome, tray | C | Excluded (design section 11, requirements section 2) |

## 6. Findings (severity ranked)

S1 blocks or misleads, S2 major friction, S3 polish.

**S1**: none observed.

| ID | Sev | Finding | Fix direction |
|---|---|---|---|
| UI-01 | S2 | Browse puts capture, search (3 buttons), 6-9 filters, two Clear buttons and Refresh above the list | One toolbar row, filter panel, chips, single Clear |
| UI-02 | S2 | Rows read as three prose lines with ISO dates and no visual encoding | Completion circle, title, one chip row, relative dates |
| UI-03 | S2 | Navigation is one flat list with admin links mixed with reviews and no icons | Grouped sections, icons, quiet footer group |
| UI-04 | S2 | Editor is one long form with typed ISO dates; conflict view is raw JSON | Sectioned pane, date affordance, field-by-field comparison |
| UI-05 | S2 | Plan day stacks nine or more sections and four buttons per entry | Capacity meter, compact entries, picker beside or below with clear hierarchy |
| UI-06 | S2 | Today uses sentences for capacity, focus and WIP; seven toggle buttons act as tabs | Meters with text equivalents, focus group, tab semantics |
| UI-07 | S2 | No selected-row state while the editor is open; list hidden below 1100 px | Selected row, Back with context |
| UI-08 | S2 | Done/Reopen control fails Label in Name (F06) | Icon-only circle whose name is the action; no visible text mismatch |
| UI-09 | S2 | No tokens for spacing/type/elevation/state; one global stylesheet | Token layer and component CSS |
| UI-10 | S2 | No skeletons or feedback; status is one reserved text line | Skeleton rows, inline row pending state, status region |
| UI-11 | S3 | Dead code: `TaskList.tsx`, `CloseGuard.tsx`, `.app-body`, `.task-count`; duplicate `.task-meta` | Remove after repo-wide check |
| UI-12 | S3 | Raw ISO timestamp read by screen readers on every row | Remove or replace with a useful accessible description |
| UI-13 | S3 | Shortcuts only in the footer; empty state offers no next action | Cheat-sheet, empty states with one action |
| UI-14 | S3 | Projects screen duplicates the sidebar list | Keep the screen but present it as cards with counts and a primary action |
| UI-15 | S3 | `aria-label="Data management"` covers review links | Rename groups to match content |

## 7. Baseline contrast (WCAG 2.2)

Measured from `src/styles.css` tokens (script kept outside the repo). All required pairs pass AA;
the only sub-3:1 pair is the decorative `--line` divider.

| Pair | Light | Dark |
|---|---|---|
| text / surface | 15.00 | 14.45 |
| muted / surface (canvas) | 6.18 (5.75) | 8.40 (9.43) |
| accent / surface | 7.24 | 9.44 |
| on-accent / accent | 7.24 | 9.63 |
| control border / surface (canvas) | 3.37 (3.14) | 4.23 (4.74) |
| focus / surface (canvas) | 6.46 (6.02) | 11.09 (12.44) |
| error / error-surface | 6.37 | 8.10 |
| warning / warning-surface | 6.45 | 8.18 |
| line / surface (decorative) | 1.34 | 1.58 |

## 8. Decisions needed

Defaults from the prompt's checkpoint: visual direction (calm Fluent-inspired neutral canvas,
evolved green accent, Segoe UI Variable), 44 px hit areas, no category B items, no board view,
tokens as CSS custom properties. Confirmed or overridden in the decision log of
[`ui-modernization.md`](ui-modernization.md).

## Appendix A - Reproduction

```powershell
$env:PATH = "$env:LOCALAPPDATA\Programs\CueBuildTools\node-v26.14.0-win-arm64;$env:USERPROFILE\.cargo\bin;" + $env:PATH
npm.cmd ci; npm.cmd run typecheck; npm.cmd test; npm.cmd run build
```

## Appendix B - Native baseline evidence

Captured from the real Tauri/WebView2 window (Windows 11, ARM64) with a throwaway preview build under
its own identity (`local.cue.desktop.uipreview`, product "Cue (UI Preview)", loopback inspection port
9455). No acceptance identity, port or user data was touched and nothing in `src-tauri/` changed. The
baseline is a pristine export of `7e4ad02`. The capture kit and the images live outside the repository
(session files, `ui-preview\`): they are review evidence, not product code.

| Item | Result |
|---|---|
| Matrix | 31 named states. Rich data (45 tasks, 3 projects, 5 tags, open daily and weekly reviews): 27 states, covering every screen, filters open, no-results, delete and unsaved-changes dialogs, error notice, editor conflict and loading. Empty (1), one task (1) and large data (2: 1,200 tasks over 12 pages, with Load more) |
| Variants | Light and dark at 1024x768 for every state. Main screens add 640x480 (minimum window), forced colors, 200% zoom (512x384 CSS px) and, for Inbox and Today, 1600x900. A full-page image sits beside each viewport image |
| Baseline images | Development build of `7e4ad02`: 150 images. Optimized production-CSP build of `7e4ad02`: 138 images (rich data only). Both captured with no console errors, exceptions, CSP violations or failed requests |
| Baseline cost (optimized build, large data) | CPU per keystroke while typing in capture or search: 5.3 ms and 4.8 ms with 100 rows, 22.6 ms and 20.4 ms with 1,200 rows. Load 100 more: 156 ms median. View switch: 47 ms median. DOM nodes with the first 100 rows: 1,113 (about 11 per row) |
| Baseline reading | The images confirm section 4: uniform 44 px outlined buttons, text-only navigation, prose row meta with ISO dates, and an editor that is one long form. The 640x480 and 200% zoom variants stay usable but long: no horizontal overflow |

Reproduce with the kit's `all.mjs --mode prod --scenarios empty,one,large,rich --full`. The after
images, their pixel diffs against the baseline and the performance runs are listed in
[`ui-modernization.md`](ui-modernization.md) section 11.
