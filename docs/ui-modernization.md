# Cue - UI modernization design

Phase 2 of [`modernize-cue-ui.prompt.md`](../.github/prompts/modernize-cue-ui.prompt.md), based on
[`ui-audit.md`](ui-audit.md). Scope: presentation and interaction only. Nothing under `src-tauri/`,
no IPC, schema, backup-format or CSP change.

## 1. Decision log

| # | Decision | Source |
|---|---|---|
| D-01 | Visual direction: calm, Fluent-inspired neutral canvas; one accent evolving today's green; Segoe UI Variable with Segoe UI fallback (local fonts only); light/dark from the OS | User, checkpoint |
| D-02 | Control size: hit areas stay at least 44 px. Regular controls are 44 px tall. Compact controls (row actions, icon buttons inside cards) are 32 px visually with a 44 px hit area from an `::after` extension | User, checkpoint |
| D-03 | Optional additions: keyboard shortcut cheat-sheet only. No command palette, theme/density override or drag reordering | User, checkpoint |
| D-04 | Board view: not built. Recommendation in section 9 | User, checkpoint |
| D-05 | Styling: CSS custom-property tokens in a few imported stylesheets. Tailwind stays imported for its reset only; no utility classes | User, checkpoint |
| D-06 | **Supersession**: D16 and milestone-3-design section 11 ("keep the established visual system") are superseded for palette, type, spacing, radii and layout only. Every non-visual obligation in sections 10 and 11 (WCAG AA, keyboard, focus restore, IME/bidi, no drag-only, no hover-only, shortcuts, 44 px hit areas, forced colors, reduced motion, 320 px reflow) stays | Prompt, user request |
| D-07 | Rejected: quick-action buttons on every active row. They add two tab stops per row on 100-row pages. Existing non-active-row actions (Activate, Resolve waiting, Archive) stay | Design |
| D-08 | Filters live in an inline disclosure panel, not a popover: no focus trap, no z-index, no Escape conflict with the editor | Design |
| D-09 | Sidebar collapse is in-memory only and follows window width. Nothing is persisted | Design |
| D-10 | Dates in rows are short local text ("Today", "Fri", "5 Dec") derived from `page.localDate` and the date-only string; no `Date.now()`, no time zones | Design, invariant 5 |
| D-11 | No optimistic UI. A row shows a pending state; completion styling applies only after the commit is acknowledged | Invariant 3 |

## 2. Principles

1. **The list is the product.** Chrome recedes; the task list gets the width and the first screenful.
2. **One primary action per surface.** Everything else is secondary or subtle.
3. **Glanceable state.** State is shape plus icon plus text, never color alone.
4. **Disclose volume, not consequence.** Long explanations move behind disclosures or `aria-describedby`; consequence and safety text stays reachable by keyboard and screen reader.
5. **Truthful feedback.** Pending, then committed. Errors, conflicts and unknown outcomes keep their existing flows and copy.
6. **Keyboard first, mouse friendly.** Native elements, visible focus, labelled controls, no drag-only.
7. **Tokens only.** No literal colors, sizes or durations in component CSS.
8. **Calm motion.** 200 ms or less, after commit only, none under reduced motion.

## 3. Tokens

All measured with the WCAG 2.2 formula. Required: text 4.5:1, essential controls and focus 3:1.

### 3.1 Color roles

| Token | Light | Dark | Use |
|---|---|---|---|
| `--canvas` | `#f2f4f2` | `#0d1310` | App background |
| `--surface` | `#ffffff` | `#151d19` | Cards, list, inputs |
| `--surface-hover` | `#f5f8f6` | `#1b2520` | Row and nav hover |
| `--surface-selected` | `#e1f0e9` | `#1d3a2e` | Current nav item, open task row |
| `--text` | `#17201c` | `#edf3ef` | Primary text |
| `--muted` | `#4f5f58` | `#a7b8af` | Secondary text |
| `--line` | `#dde4e0` | `#28352e` | Decorative dividers and card edges |
| `--control` | `#75877d` | `#6c8478` | Input and button borders (3:1) |
| `--accent` | `#11705a` | `#5fd0a2` | Primary action, links, focus picks |
| `--accent-hover` / `--accent-pressed` | `#0d5f4c` / `#0a4e3f` | `#7ddcb4` / `#4ab88b` | States |
| `--accent-subtle` | `#dff0e8` | `#17372b` | Tinted chips and meters |
| `--on-accent` | `#ffffff` | `#06231a` | Text on `--accent` |
| `--focus` | `#0b6b53` | `#8fe3bf` | Focus ring |
| `--danger` / `--danger-subtle` | `#b3261e` / `#fde8e6` | `#ff9c9c` / `#3b1f23` | Errors, overdue, destructive |
| `--warning` / `--warning-subtle` | `#8a5100` / `#fff2d1` | `#f0c24f` / `#3a2e12` | Over capacity, unknown effort, stale |
| `--success` / `--success-subtle` | `#19753c` / `#e0f3e6` | `#6fd491` / `#153322` | Saved, completed |
| `--info` / `--info-subtle` | `#0b5cad` / `#e3eefb` | `#8bbcf5` / `#142a45` | Waiting, informational |
| `--neutral-subtle` | `#e9edea` | `#202b25` | Plain chips |

Measured minima (light / dark): text on surface 16.67 / 15.28; muted on surface-selected 5.74 /
5.96; accent on surface 6.02 / 9.03; on-accent on accent 6.02 / 8.73; control on canvas 3.44 /
4.66; focus on selected 5.50 / 8.20; success on success-subtle 4.97 / 7.53 (lowest overall). A
unit test parses `tokens.css` and enforces 33 pairs per theme.

### 3.2 Type, space, shape, motion

| Group | Tokens |
|---|---|
| Font | `"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`; headings use `"Segoe UI Variable Display"` first |
| Size / line | caption 12/16, small 13/18, body 14/20, title 15/22 (task titles), section 16/24, page 24/32, display 28/36; weights 400, 500, 600 |
| Space | 2, 4, 8, 12, 16, 20, 24, 32, 40 px (`--sp-0` to `--sp-10`); gaps between interactive controls are at least 8 px |
| Radius | 4 (chips, kbd), 8 (controls), 12 (cards, dialogs), full (circles, pills) |
| Elevation | 0 none; 1 card (1 px `--line` ring plus a 1 px soft shadow); 2 dialog (ring plus 24 px soft shadow). Cards also keep a transparent border so they show in forced colors |
| Motion | fast 120 ms, base 180 ms, `cubic-bezier(.2, 0, 0, 1)`; all disabled by the existing reduced-motion rule |
| Size | regular control 44; compact control 32 (hit area 44); sidebar 232, rail 60; content max 960; detail pane 440; sticky offset `--sticky-top` 0 (49 at 640 px and below) |
| Breakpoints | below 641 px menu bar; 641-899 rail; 900 and up full sidebar; 1280 and up list and detail side by side (below that the editor is a full-width page with Back, as today at the default 1024 px window) |

## 4. Icons

Inline SVG React components (`src/components/ui/Icon.tsx`), 24 px grid, 1.75 px round stroke,
`currentColor`, `aria-hidden`. No files, fonts or `data:` URIs, so the production CSP is
unaffected. Set: today, inbox, upcoming, waiting, someday, all, done, archive, trash, project,
tag, search, filter, sort, refresh, plus, close, chevron-down/right/left, flag, calendar, clock,
checklist, info, warning, error, success, review, settings, backup, keyboard, focus, up, down,
edit, restore, menu, device.

## 5. Components

| Component | Anatomy and states | Accessibility contract |
|---|---|---|
| **AppShell / Sidebar** | Head: brand, quiet "On this device" chip and (narrow windows) the Menu toggle. `nav` "Task views" with groups that have `aria-label`s but no visible headings (Today; Tasks: Inbox, Upcoming, Waiting, Someday, All tasks; Projects: Projects and each project; Review: Daily, Weekly; Library: Completed, Archived, Trash), then `nav` "Settings and data" (Planning settings, Manage groups, Backup & restore). Icon plus label plus count badge. Selected = `--surface-selected` plus `aria-current="page"`. Keyboard shortcuts is an icon button in the page header | Stays `aside.sidebar` with `nav` landmarks and `button` items; names keep the form `Inbox 12` so `/^Inbox/` still matches; group labels are not headings. The narrow-window Menu closes on Escape and when focus leaves it |
| **PageHeader** | `h1` (page 24/32), optional subtitle (date on Today), actions slot, live status line | `h1` keeps `tabIndex={-1}` and receives focus on screen change; exactly one `role="status"` for the save status |
| **CaptureBar** | One 48 px line: plus icon, input, counter (shown while typing), `Add` button. Hint copy shown on focus (always visible at 640 px and below) and always linked by `aria-describedby` | Label "Add to Inbox" (visually hidden), input `#task-title`, submit button named "Add to Inbox"; IME and paste guards unchanged |
| **Toolbar** | Search field (input plus trailing Clear and Search icon buttons), Filters button with active count and `aria-expanded`, Sort select, Refresh icon button | All current names kept: Search, Clear search, Search all tasks, Refresh, Sort |
| **Select** | Shared native dropdown across sorting, filters, task editing, the planner and restore mode. A decorative inline chevron is inset 12 px from the trailing edge; 40 px of trailing padding reserves space between option text and the arrow | Native labels, keyboard selection, disabled states and popup behavior stay intact. The arrow cannot intercept clicks, follows text direction and uses system colors in forced-colors mode |
| **FilterPanel + chips** | Inline disclosure with the existing controls in a responsive grid; active filters as removable chips; "Clear filters" in the panel, "Clear search and filters" beside the chips | Labels unchanged; tags stay a `fieldset` named "Tags (any selected tag)"; chip remove buttons named "Remove filter: ..." |
| **TaskRow** | 44 px circular complete control, title button (`.title-button`, `data-task-id`), chip row (due, status, importance, project, tags, checklist, estimate, mode, planned), Waiting reason line, optional action cluster for Waiting/Someday, Restore in Trash. States: hover, focus, selected (editor open), pending, done (muted, struck after commit), stale (disabled) | Complete control name stays `Complete <title>` / `Reopen <title>` (`aria-label`). Its only visible content is the circle, so there is no visible label to mismatch (WCAG 2.5.3). A visually hidden `Complete` / `Done` keeps the exact `textContent` the native M2 completion timing polls. Row stays one `li`; selected title carries `aria-current="true"` |
| **Chip** | Icon plus text, tones: neutral, accent, info, warning, danger, success | Never color-only; tone text and icon are paired; SR-only suffix where meaning needs it ("High importance", "2 of 5 checklist items done") |
| **SectionHeader** | Sticky `h3` with a count beside it | Heading text unchanged ("Due today", "Next 7 days", "Later", "Follow-up due / overdue") |
| **EmptyState** | Icon, heading (existing copy), one supporting sentence, one action | Heading text unchanged ("A clear place to start.", "No live waiting tasks.") |
| **Skeleton** | 5 placeholder rows with a shimmer; `aria-hidden` | Never shown as or instead of an empty state; status text still says "Opening your tasks..." |
| **Notice** | Icon plus title plus body plus actions; tones danger, warning, info, success | `role="alert"` where it is today; Technical details disclosure unchanged |
| **DetailPane (editor)** | Header (Back, title, dirty indicator that wraps rather than squeezing the title), sections: Details, Status and priority, Schedule, Organize, Checklist, Plan link, Progress, Lifecycle, Saved metadata; sticky Save/Cancel. Checklist actions move below their field when the editor content is 480 px or narrower | Same labels, ids and order of fields; `region` named "Task details"; conflict region keeps its name and buttons. Routine progress precedes Archive/Trash in both visual and keyboard order |
| **Meter** | Native `<meter>` for capacity, WIP and checklist progress, with the existing sentence as visible caption | Text equivalent always present (`.planning-summary` keeps its sentences); unknown effort is a separate warning chip, never a fill |
| **SegmentedControl** | Toggle buttons with counts (Today sections) | Keeps `role="group"` and `aria-pressed` |
| **Stepper** | Numbered circles, labels, remaining counts | Button text still starts "2." (the visible step number); `aria-current="step"` |
| **Dialog** | 520 px (never wider than the viewport minus 32 px), 12 px radius, title, body, right-aligned actions (Cancel first; danger or primary action last) | Native `<dialog>`, focus trap and restore as today; `data-safe-focus` on the safe action |

## 6. Screens: before and after

| Screen | Before (baseline) | After |
|---|---|---|
| Shell | 192 px text-only sidebar, 32 px page heading, "On this device" in the header, footer hint | 232 px grouped icon sidebar (rail below 900 px, menu below 641 px), 24 px header with live status, device chip in the sidebar head, shortcuts dialog from a header icon button |
| Capture | Label, 48 px input, 44 px button, counter, two helper lines on every screen | One 48 px bar on every screen (D01); counter while typing; hint on focus |
| Browse views | Search plus 3 buttons, 6-9 open filters, 2 Clear buttons, Refresh, prose summary, list | Toolbar row, filter chips, collapsed filter panel, count caption, grouped sticky headers, list card, Load more footer |
| Task row | Text button, title, up to 3 prose meta lines, ISO dates | Circle, title, one chip row, relative dates, selected and pending states |
| Editor | One long form, helper paragraphs, ISO text dates, JSON conflict dump | Sectioned pane, concise captions, date field with Today/Tomorrow/Next week/Clear shortcuts (typed `YYYY-MM-DD` still works), field-by-field conflict comparison with raw JSON in a disclosure |
| Today | Sentences, 7 toggle buttons, bold "Focus pick" | Summary strip with capacity meter, WIP and focus chips; segmented sections in two groups (plan, attention); focus picks as accent chips |
| Plan day | Date form, notices, summary, preview, list with 4 buttons per entry, picker below | Header with date, capacity meter, chosen list with icon buttons (same accessible names), picker in a second column on wide windows, explanations behind disclosures |
| Daily / weekly review | Long stepper labels, up to 11 buttons per candidate | Numbered stepper, candidate cards with a primary action and subtle secondary actions |
| Planning settings | Fieldset of three inputs and long helper | Card with three labelled fields, concise hints, unchanged validation |
| Manage groups / Projects | Plain lists | Cards with counts, chips and primary create action |
| Backup & restore | Dense run of fieldsets and buttons | Three cards (Export, Restore, Recovery copies) with the same controls and copy |
| Dialogs and notices | One look | Dialog and Notice components with icons and tones |

## 7. States (S01-S18)

| State | Presentation |
|---|---|
| S01 loading | Skeleton rows plus status text; capture disabled as today |
| S02, S03 empty, filtered empty | EmptyState with the existing heading; filtered shows chips and Clear |
| S04 dirty | "Not saved" chip in the pane or plan header; guard dialog unchanged |
| S05 saving | Row or pane shows a pending spinner icon; controls frozen as today |
| S06 saved | Status line: "Change saved on this device." with success icon; after commit the row animates the check (reduced motion: none) |
| S07-S10 not committed, unknown, refresh failed, conflict | Notice (danger or warning) with the existing buttons (Retry same operation, Check operation, Refresh saved change) and the new comparison |
| S11 stale | Warning notice plus disabled rows, as today |
| S12 unknown effort, over capacity, WIP | Separate warning chips beside the meter; never a "fits" claim |
| S13-S18 | Same copy and flows in Notice and card layouts |

## 8. Interaction rules

- **Focus**: visible ring is `outline: 2px solid var(--focus)` with 2 px offset; forced colors map to `Highlight`. Focus restore (`src/lib/focus.ts`, `Modal.tsx`) is unchanged. Collapsing the sidebar never removes a focused element from the DOM. Clear search moves focus to the search field, because the Clear button disappears with the text. Sticky bars reserve `scroll-padding`, so focus is never scrolled underneath them.
- **Keyboard**: Ctrl+N, Ctrl+F, Ctrl+S and Escape unchanged. Escape inside the filter panel closes the panel first, not the editor.
- **Pending**: a row or pane in flight shows a spinner; the prior list stays visible; no completion styling until the acknowledgement.
- **Motion**: check draw and chip fade only, 120-180 ms; the existing global reduced-motion rule disables all.
- **Responsive**: min window 640x480; at 320 CSS px (200% zoom) nav is a disclosure menu and content is one column; chips wrap.
- **Split panes**: from 1280 px, the list and editor share the viewport space remaining below the header and capture bar, and scroll independently. Each scroller reserves space for its sticky controls. The work area can scroll when alerts need more room, without shrinking the panes below a usable minimum.
- **Performance**: `TaskRow` is `React.memo`; icons are static; rows use `content-visibility: auto` with an intrinsic size; typing in capture never re-renders rows.

## 9. Slice plan and impact

| Slice | Scope | Test impact | Harness impact |
|---|---|---|---|
| 0 | `styles/` tokens, base, components; `Icon`, `Chip`, `Notice`, `EmptyState`, `Skeleton`; `lib/dates.ts`; token contrast test | New tests only | None |
| 1 | Sidebar, header, status line, capture bar, shortcuts dialog | None expected | `.sidebar nav button`, `#task-title`, `.capture button[type=submit]` kept |
| 2 | Row, toolbar, filter panel and chips, skeleton, empty states | Filter tests open the panel first (about 10); three due-label assertions | `.browse[aria-busy]`, `[data-task-id] .title-button` kept |
| 3 | Editor | Few | `.editor`, `#edit-estimate`, `.metadata dt`, `.editor fieldset` kept |
| 4 | Today and Plan day | Minor | `.planning-summary` text, `.planner`, `#plan-budget`, `.plan-entries > li`, `.planner [role=status]` kept |
| 5 | Reviews and settings | Minor | `.review-steps button[aria-current=step]` text, `[aria-label="weekly review"]`, `#settings-wip` kept |
| 6 | Groups, Projects, Backup, dialogs, notices | Minor | `.import-preview fieldset legend`, `#import-mode`, `.backup-result`, dialog button text kept |
| 7 | Polish, dead code, final matrix | None | None |

**Board view recommendation (D-04)**: build later as three status-filtered queries with their own
cursors and per-column totals. Reuse `browse_tasks`; do not slice one 100-row page into columns,
which would misstate totals.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Hidden filter panel breaks tests that query its controls | Panel stays mounted; tests gain one `openFilters` helper |
| New DOM breaks native harness selectors | Keep every listed hook; run the harness if the toolchain allows |
| CSP: dev allows inline styles, production does not | Verify in an optimized build with CDP console capture |
| Whole-tree re-render on each `update()` | Memoized rows; capture input state unchanged |
| Forced colors drops backgrounds and fills | Transparent borders, `<meter>`, text equivalents |
| Large rows list cost | `content-visibility: auto`, no per-row listeners beyond buttons |

## 11. As built: evidence and deviations

The slices of section 9 are implemented. Images, the capture kit and raw measurements live outside
the repository (session files, `ui-preview\`); the commands below reproduce them. Nothing was
committed, and nothing under `src-tauri/` changed.

### 11.1 Results

Verified on one optimized (LTO) preview build made after the last source edit, with data seeded
for the day of the run. The capture kit and its output are outside the repository (session files,
`ui-preview\`); `ui-preview\README.md` lists the commands.

| Check | Result |
|---|---|
| `npm.cmd run typecheck` | Passes |
| `npm.cmd test` | 14 files, 205 tests pass (HEAD: 184). New: token contrast and date helpers, native-harness hook contracts, Clear-search focus, narrow-window menu. Changed: tests that now open the collapsed Filters panel first (`openFilters`) and the relative due-label assertions |
| `npm.cmd run build` | JS 408.36 to 427.73 kB (gzip 118.85 to 125.13); CSS 18.11 to 44.64 kB (gzip 4.90 to 9.33) |
| `npm.cmd run native:build` | Optimized normal-use ARM64 executable built at `src-tauri\target\release\cue.exe`. Its frontend JS and CSS match the verified preview assets byte-for-byte. The normal-use executable was not launched against saved user data |
| CSP | `dist` CSS has no `data:` or `url(`; `index.html` has no `<style>` or `style=`; 0 console, exception or CSP entries in any capture run |
| Capture matrix `after-final-3` | 150 entries (80 viewport shots, 70 full-page), 0 failures, 0 console errors, 0 horizontal overflow. Four scenarios (empty, one, large with 1,200 tasks, rich); light, dark, forced colors, 200% zoom; 1024x768, 640x480, 512x384, 1600x900 |
| Hook contract rehearsal | 17 of 17 steps (the M2 and M3 flows, with the scripts' own helpers, against the optimized app) |
| Reflow at 320 CSS px | 19 of 19 screens: no horizontal page scroll, nothing off screen |
| Click and sticky audit | 4,610 control checks on 78 matrix screens, plus the 19 reflow screens: 0 stolen-click points, 0 sticky bars without `scroll-padding`. Sensitivity: re-adding `gap: 0` to the checklist actions gives 6 stolen-click points (the reviewed defect), and removing the scroll padding flags `.editor-actions` |
| Focus not obscured | 9 of 9 walks with real Tab and Shift+Tab key events at 1024, 1366 and 320 px: the editor (133 stops each), Upcoming (87 stops each), and the section header sticks |
| Narrow-window menu | 10 of 10 checks with trusted mouse and key events at 320 px: open, choose a view (menu closes, focus returns to Menu), Menu button, Escape, Enter, Tab past the last item, click on the page |
| Reduced motion | A/B of computed `animation` and `transition`: everything is off under `reduce`, including `dialog::backdrop`, and on under `no-preference` |

Typing cost on the `large` scenario (1,200 tasks, optimized build, same machine and session;
CPU per keystroke from `Performance.getMetrics`, which is stable; frame latency was too noisy to
use):

| Case | HEAD | Now |
|---|---|---|
| Capture, 100 rows loaded | 5.02 ms | 4.84 ms |
| Search, 100 rows loaded | 5.29 ms | 4.54 ms |
| Capture, 1,200 rows loaded | 21.49 ms | 8.15 ms |
| Search, 1,200 rows loaded | 19.33 ms | 7.97 ms |
| Load 100 more (median) | 155 ms | 138 ms |
| Switch view (median) | 47 ms | 48 ms |
| DOM nodes with the first 100 rows | 1,113 | 2,053 |

Without `content-visibility: auto` the extra markup cost about 25 ms per keystroke at 1,200 rows
(deviation 6).

An independent read-only code review found six issues (checklist hit areas, sticky bars against
focus, Clear-search focus, the M1 token names, media-query order, truncated hint and chips). All
are fixed (deviations 9 to 14). The audit then found a seventh, the open narrow-window menu
(deviation 11), also fixed.

Where the evidence is: HEAD images in `shots\before-prod`, the final matrix in
`shots\after-final-3` (with `manifest.json` and `audit.json`), `shots\reflow-320-final2`,
`shots\obscured-final-b`, and the timings in `shots\perf\`. Earlier captures are kept for
comparison but were taken at another display scale (see 11.4).

### 11.2 Deviations and corrections

Sections 5 and 6 were corrected in place after implementation for four items: the sidebar anatomy
(device chip in the head, shortcuts as a header icon button, a second `nav` for settings and
data), the complete control (visually hidden `Complete` / `Done`), the stepper text, and the
520 px dialog. Everything else that differs from the design:

| # | Design said | As built | Why |
|---|---|---|---|
| 1 | Content max 960 px | 960 px, widening to 1440 px while the editor is open (side by side from 1280 px) | The editor needs its 440 px pane without squeezing the list |
| 2 | Row animates the check after commit | The check draws only where a completed row stays in the list (Completed, All). In open-only views the row leaves after the commit | Nothing to animate once the row is gone |
| 3 | Notice, SegmentedControl, Meter, SectionHeader as components | CSS classes on the existing elements (`.notice`, `.segmented`, `<meter>`, `.section-header`). Extracted components: Icon, Chip, EmptyState (with Skeleton), Sidebar, CaptureBar, TaskRow, BrowseControls, BrowseList | The state machine stayed in `App.tsx`; a wrapper per class added nothing |
| 4 | Archived shown as a header chip | A `.lifecycle-label` banner with an icon, like "In Trash" | Keeps the native harness hook and treats both lifecycle states alike |
| 5 | Motion: check draw and chip fade | Also a 120 to 180 ms fade on dialogs, their backdrop and notices. All of it is off under reduced motion, including `::backdrop` (fixed after the first check: `*` does not match it) | Cheap, and consistent |
| 6 | Rows use `content-visibility: auto` | From the 31st row of each list; row focus rings are inset there | Keeps typing cost flat at 1,200 rows (see 11.1) |
| 7 | Raw timestamp read per row (UI-12) | The row `<time>` keeps `dateTime` and is `aria-hidden` | The text was never visible; the M1 harness reads the attribute |
| 8 | Remove `TaskList.tsx`, `CloseGuard.tsx` and unused CSS (UI-11) | Done. Neither component was imported at HEAD. `docs/milestone-1-acceptance.md` still names `CloseGuard` as historical evidence and is unchanged | Dead code |
| 9 | Not in the design: sticky bars | `.section-header`, `.editor-actions` and the narrow menu bar are sticky. `--sticky-top` (0, or 49 px at 640 px and below) offsets the header, and `scroll-padding` on `html` and on the side-by-side `.editor` reserves their height | Without it keyboard focus can scroll a control underneath a bar (WCAG 2.2 SC 2.4.11). Found by code review, then checked with real Tab walks (11.1) |
| 10 | 44 px hit areas (D-02); the 32 px checklist icon buttons get theirs from an enlarged halo | The three actions are 12 px apart (44 px pitch) and, at 400 px and below, wrap onto their own row under the field | Two adjacent halos overlapped and the right edge of one button fired its neighbour (code review; reproduced by the audit in 11.1) |
| 11 | Narrow-window nav is a disclosure menu (section 8) | It also closes on Escape and when focus leaves it, like the filter panel | The open menu covers the page, so focus could land on a control hidden behind it |
| 12 | Hint on focus; chips wrap at 320 px (sections 5 and 8) | At 640 px and below the hint is always visible and wraps. `.chip-text` wraps (`overflow-wrap: anywhere`); the first build had cut long names with an ellipsis | Truncation lost information at 320 px (WCAG 1.4.10 reflow) |
| 13 | Not specified for Clear search, which hides when the field is empty | Focus moves to the search field | The button disappears with the text, so focus fell to the page body (a regression against HEAD, found by code review) |
| 14 | New colour role names (section 3.1) | `--error`, `--error-surface` and `--warning-surface` stay as aliases of the new roles | The M1 contrast probe reads those names from the stylesheet |

### 11.3 Native harness hooks

| Status | Hooks |
|---|---|
| Kept as they were | `#task-title`, `.capture button[type=submit]`, `.task-row[data-task-id]`, `.title-button`, `.task-title`, `time[dateTime]`, `.browse[aria-busy]`, `.browse .list-heading h2`, `#task-search`, `.search-form button[type=submit]`, `.sidebar nav button` (prefix match), `nav[aria-label="Task views"]`, `.editor`, `#edit-*`, `#checklist`, `.checklist`, `.metadata`, `.group-section`, `#group-name`, `dialog .danger`, `.dialog-actions button`, `.import-preview fieldset legend`, `#import-mode`, `#replace-confirmation`, `.backup-result`, `.planner`, `#plan-budget`, `.planning-summary`, `.plan-entries > li`, `#settings-wip`, `.review-steps button[aria-current=step]` (text "2."), every button label the scripts click |
| Restored after the first implementation pass | `.complete-control` text (`Complete` / `Done`), Refresh `textContent`, `.filters` as the panel root with direct `label` children, `.lifecycle-label` text `Archived` |
| Deliberately changed | `scripts/native-m2-acceptance.mjs` (`--review-gaps`): open the collapsed Filters disclosure before the trusted tag clicks. Three added lines |
| Already stale at HEAD, left alone | M1 waits for `#field-error` and the text "A save is still in progress", neither of which exists at HEAD (`CloseGuard` was never imported). M2 waits for "Save your changes before leaving?" after Back to tasks, but Back opens "Save your task edits before returning?" (`returnFromEditor` is unchanged) |
| Not run | The three native harness executions. Their acceptance builds share identities, ports and native file dialogs with earlier evidence runs, and M3 refuses an existing root |

Substitutes that were run: a static label audit and a HEAD-versus-now class/id count for every hook
the three scripts use, four jsdom contract tests (`App.test.tsx`: harness hooks and
`.lifecycle-label`), and a rehearsal of the M2 and M3 flows with the scripts' own `click`,
`trustedClick`, `fill` and `select` helpers against the optimized app (17 steps; the
`window.__m2*` instrumentation exists only in acceptance builds, so those waits became DOM waits).
A rehearsal is not an acceptance run.

### 11.4 Open items and risks

- Not exercised: Narrator, a real IME, OS midnight and DST rollover, x64 timings, native file
  dialogs, window chrome. The Backup import-preview states (conflicts, replace confirmation,
  recovery list) were checked only in a development build with mocked `m2Api` results.
- `<meter>` in forced colors is verified in emulation, not in a native high-contrast theme.
- CSS grew from 18.1 kB to about 44 kB and JS by about 5 percent; startup was not measured.
- `content-visibility: auto` makes off-screen row heights estimates (76 px) until they have been
  rendered, so the scrollbar thumb can shift slightly while scrolling a long list.
- Pixel comparisons across capture sessions are unreliable: the display scale (`devicePixelRatio`
  1 to 1.5) and the OS reduced-motion setting changed between sessions, and the unchanged HEAD
  build differed from its own earlier capture by 5 to 7 percent of pixels. Review images side by
  side, not as diffs.

### 11.5 Backlog (not built)

Class B (needs a new command, domain change or persisted preference): manual theme or density
override, saved views, quick-add syntax, inline title and priority edits from a row, bulk select
and actions. Class A candidates left out by decision: Ctrl+K command palette, drag reordering in
Plan day (Move up and Move down exist), a board view (see the recommendation in section 9).

### 11.6 Integration with later milestone changes

The UI revision `e627a24` was combined with `main` revision `3e014fb`, retaining its
stale-intent retry guard, parallel planner reads, conflict focus handling and single review
reload per acknowledged change. Native sources are unchanged from that `main` revision.
Three tests in `States.test.tsx` were adapted to the Filters disclosure and the deadline
and follow-up chips without dropping the original state checks. The combined App, M3, States
and native-acceptance helper suites pass all 221 tests; the production frontend build passes.
The native screenshots and performance evidence above describe the original UI verification,
not a new native runtime run of this integration.

### 11.7 Task-details spacing follow-up

The task-details review produced these corrections:

| Finding | Correction |
|---|---|
| Checklist action hit areas reached into the input edges | 12 px gaps separate fields, rows and compact actions. A pane-width container query moves actions below the field at 480 px or narrower, including the 440 px split pane. Its checklist inputs now measure 301.6 px instead of about 185 px |
| Save/Cancel started below the visible split pane | From 1280 px, the list and editor share the remaining viewport height and scroll independently. Save/Cancel is visible immediately; long notices can scroll the work area without collapsing the panes |
| The dirty badge squeezed the heading at 320 px | The heading cannot shrink, the empty status container is hidden, and the dirty badge wraps to a separate line when necessary |
| Mark progress touched Archive/Delete | Routine progress precedes lifecycle actions in both visual and keyboard order, with a 16 px group gap and a divider |
| Field and section spacing was inconsistent | Block-level text controls remove baseline spacing; labels have 4 px control gaps, fields have 16 px separation, helpers have 8 px top spacing, and nested fieldsets have 24 px section spacing |

The work area and both scrolling panes are positioned containing blocks. This keeps absolute
screen-reader labels and timestamps from creating phantom outer scrollbars. Opening a lower
list item also scrolls the selected row into view without taking focus from the editor's Title;
Back returns focus to the visible invoker.

Follow-up verification used the final production preview and synthetic data:

- App, M3 and States: 198 tests passed, including new footer-order and selected-row regressions.
  The production frontend and normal Windows executable were rebuilt; the executable contains
  the final frontend asset names.
- Ten layout combinations passed at widths from 320 to 1440 px, including short windows,
  light/dark themes and forced-colors emulation. Checks cover initial Save/Cancel visibility,
  heading fit, checklist edge hit targets, field spacing, action separation and both document
  and work-area overflow. The geometry run reported no console or CSP entries.
- Six All tasks/Upcoming cases passed independent scrolling, selected-row visibility, editor
  focus, return focus and long-notice overflow checks.
- 660 trusted Tab/Shift+Tab stops at 1024, 1366 and 320 px remained unobscured; sticky section
  headers retained their pinning.
- The 17-step native DOM-contract rehearsal passed with no console or CSP entries. This is
  not a rerun of the full M2/M3 native acceptance suites; native sources were not changed.

Evidence is retained in the session's `files\ui-preview\shots\task-details-fixed-final`
and `task-details-fixed-final-focus` folders. Earlier results above remain historical.

### 11.8 Today screen GTD execution improvements

Execution-focused Option A redesign of Today (`src/components/Planning.tsx`, `src/App.tsx`,
`src/styles/layout.css`, `src/styles/screens.css`), using existing IPC commands with no
native-source changes:

- **Tasks-first layout with Right Context Rail (≥1220 px):** Merged the duplicate Today header
  into the top page header (`Today` + date subtitle, `Quick capture`, `Daily review` /
  `Resume daily review`, `Plan day`), collapsed the Inbox capture bar behind the `Quick capture`
  header toggle on Today (`#task-title` stays mounted; opens via click or `Ctrl+N`, closes via
  `Escape` when clean while always keeping drafts/errors visible), and moved `Today's pace`
  (`PlanningSummary`) and `Needs attention` (`Carryovers`, `Deadline attention`,
  `Due follow-ups`) into a sticky right context rail. All seven section buttons remain inside
  `[role="group"][aria-label="Today sections"]` via `display: contents` with unchanged
  `button.textContent`. Tasks now start at **158 px** from the top at 1280×768, 1440×900, and
  1600×900 (down from 507 px), keeping all five seeded Ready tasks above the fold.
- **Inline execution controls & trailing actions:** Added one-click Complete/Reopen circles on
  live Today rows, contextual `Start` (`todo` → `in_progress`) and `Mark progress`
  (`in_progress`) actions on Ready rows, and moved actions plus the quiet icon `Inspect or
  remove from plan` button to the trailing right edge (wrapping cleanly below titles at ≤560 px
  container width). Today's Waiting section continues to show blocker and follow-up details
  without offering inline resolution (S14).
- **GTD decision signals and Focus grouping:** Replaced plain `TaskFacts` prose on Today with
  Cue's chip anatomy (status, estimate or unknown-effort warning, relative deadline, importance,
  project, context tags, checklist progress) and removed redundant `active` and same-day
  `Already planned` text on plan tabs (`Planned today` still appears on attention tabs).
  Unfiltered single-page Ready views visually group `Focus picks` above `Planned next` using
  `h4` subheadings (keeping `h3` as `Ready (N)` and preserving flat backend order during search).
- **Single-row toolbar & quick GTD filters:** Combined Plan tabs, a compact inline search box
  (retaining exact `Search section` and `Clear search` buttons), and a collapsible `Filters`
  panel (`In progress`, `High priority`, context tags, `Clear filters`) backed by
  `get_planning_overview`'s existing `filters` parameter.
- **Seamless split-pane Task Details on Today (≥1280 px):** Mounted Today inside
  `.workspace-grid`. Opening a task swaps Task Details into the right pane while keeping the
  task list anchored at the top of the left pane (folding Pace/Attention below the list so the
  list does not jump) with independent scroll containers, selected-row highlight, and zero
  outer work-area overflow.

Verification (final production preview and synthetic data):

- Full frontend suite: 15 files / 312 tests passed (including Today GTD chip, Focus grouping,
  quick filter, inline execution, split-pane, and collapsible `Ctrl+N`/`Escape` capture tests);
  `tsc && vite build` passed.
- Seven Today native layouts (1600×900, 1280×768, 1440×900 dark and forced colors, 1024×768,
  640×480, 320×760) passed horizontal-overflow, right-rail geometry (`firstRowTop: 158 px` at
  1280/1440/1600 px), compact hit-area (both collapsed and expanded filters at 320 px),
  split-pane overflow (`workAreaOverflow: 0`), Quick capture toggle, quick filter, and zero
  console/CSP checks.
- Nine keyboard focus walks (660 Tab/Shift+Tab stops) and the 17-step M2/M3 native DOM-contract
  rehearsal passed with zero console/CSP entries. Rebuilt `src-tauri\target\release\cue.exe` and
  verified it embeds the final frontend assets (`src-tauri` unchanged).

Evidence is retained in `files\ui-preview\shots\today-opt-a-final` and `today-opt-a-focus`.

### 11.9 Plan day Dual-Pane Planning Workbench (Option 1)

Dual-pane redesign of Plan day (`src/components/Planning.tsx`, `src/App.tsx`,
`src/components/ui/Icon.tsx`, `src/styles/layout.css`, `src/styles/screens.css`), using
existing IPC commands with no native-source changes:

- **Dual-pane side-by-side layout (≥1120 px):** Collapsed the redundant top Inbox capture bar
  behind a `Quick capture` header toggle on Plan day (preserving `Ctrl+N`/`Escape` and drafts),
  widened `.work-area:has(.planner)` to 1440 px, and placed **Choose work deliberately** on the
  left beside **Chosen work** on the right in independently scrolling viewport-fit panes. Both
  panes, the live capacity meter, and `Save plan` remain visible above the fold with zero
  blind scrolling. Below 1120 px, a sticky live capacity strip with a `Your plan` / `Choose
  work` segmented switcher keeps remaining load and focus status visible while picking.
- **1-click date stepping & capacity presets:** Added `<`, `Today`, `Tomorrow`, and `>`
  dirty-guarded date steppers alongside the explicit `#plan-date` / `Review date` form, and
  inline capacity presets (`2h`, `3h`, `4h`, `6h`, `Clear`) with a live hour-and-minute readout
  next to `#plan-budget`.
- **Smart GTD candidate picker:** Added `All open`, `Needs attention` (carryovers, deadlines,
  and due follow-ups), `Inbox`, `Waiting`, and `Someday` tabs, candidate sorting (`Newest`,
  `Deadline ↑`, `Importance`, `Follow-up`), an `Unplanned` toggle, default hiding of completed
  tasks with a `Show done` toggle, and rich Cue chip metadata on every candidate row.
- **Compact chosen cards, drag-and-drop, and inline quick-estimate:** Replaced stacked 4-button
  prose cards with compact rows featuring drag-and-drop reordering, order badges, GTD chips, a
  Focus star checkbox (`Focus pick`), compact `Move up` / `Move down` / `Edit task / estimate` /
  `Remove from plan` icon controls, and a sticky atomic-save footer + staged consequences strip.
  Unestimated (and sized) open chosen tasks expose a clickable `+ Add estimate` / duration chip
  that opens an inline quick-estimate popover (`10m`–`90m` presets or custom minutes).
- **Zero false self-conflict on metadata edits:** Added `trySilentRebase` in `Planner`'s
  background refresh check so saving an inline quick estimate or returning from full Task
  Details while a plan draft is dirty silently rebases `base`, `sources`, and `details`
  whenever only task metadata changed (same epoch, same target and staged source plan
  revisions, and unchanged task eligibility), keeping `Save plan` enabled and recalculating the
  live draft preview immediately while preserving full `Plan conflict` comparison for any real
  plan or eligibility change.

Verification (final production preview and synthetic data):

- Full frontend suite: 15 files / 316 tests passed (including 4 new Option 1 Planner tests
  covering date stepping + budget presets, smart picker tabs/sort/unplanned/completed hiding,
  inline quick-estimate + silent generation rebase, and drag-and-drop reordering);
  `tsc && vite build` passed.
- Seven Plan day native layouts (1440×900 light/dirty/dark, 1280×768, 1024×768 plan/picker,
  and 320×760 plan/picker) passed zero horizontal/work-area overflow, zero compact 44 px
  hit-area overlap, single-row search bar alignment, inline quick-estimate and full Task
  Details zero-conflict rebase, and clean atomic Save checks.
- The 17-step M2/M3 native DOM-contract rehearsal passed with 0 console/CSP entries. Rebuilt
  `src-tauri\target\release\cue.exe` and verified it embeds the final frontend assets
  (`src-tauri` unchanged).

Evidence is retained in `files\ui-preview\shots\planner-opt1-verify`.

### 11.10 Quiet Sage Pill scrollbars & pane scroll polish (Style A)

Tokenized custom scrollbar styling and consistent pane scroll behavior across Cue
(`src/styles/tokens.css`, `src/styles/base.css`, `src/styles/layout.css`, `src/styles/screens.css`):

- **Quiet Sage Pill thumb (`--scroll-size: 10px`, transparent track):** Inset `3px` transparent
  border (`background-clip: content-box`, `border-radius: var(--r-full)`) renders a slim ~4–5 px
  floating rounded pill inside a 10 px grab target with no arrow buttons. Uses muted sage tints
  in Light (`rgb(79 95 88 / 28%)` idle → `52%` hover) and Dark (`rgb(167 184 175 / 26%)` idle →
  `48%` hover), shifting to Cue's forest-green / mint `--accent` while actively dragging.
- **WebView2 & High Contrast compatibility:** Standard `scrollbar-width`/`scrollbar-color`
  fallback is gated under `@supports not selector(::-webkit-scrollbar)` so Chromium 121+
  WebView2 preserves rounded inset pills; `@media (forced-colors: active)` resets scrollbars
  to native Windows High Contrast defaults.
- **Zero layout jump & contained scrolling:** Added `scrollbar-gutter: stable` on desktop
  scrolling panes (`.sidebar-panels` at ≥900 px, `.planner-pane-body` at ≥1120 px, and
  split-pane `.browse`/`.today`/`.editor` at ≥1280 px), `overscroll-behavior: contain` across
  dialogs, split panes, tag filter grids, and notice `<pre>` blocks, and `scroll-padding-block`
  for keyboard focus clearance.

### 11.11 App-wide visual cohesion pass (All 5 Pillars)

Unified the remaining 9 screens (`Daily review`, `Weekly review`, `Projects`, `Manage groups`,
`Planning settings`, `Backup & restore`, Browse views, and final `Plan day` header/baseline
polish) with Today Option A and Plan day Option 1 (`src/App.tsx`, `src/components/Sidebar.tsx`,
`src/components/Review.tsx`, `src/components/Groups.tsx`, `src/components/PlanningSettings.tsx`,
`src/components/Backup.tsx`, `src/components/BrowseList.tsx`, `src/components/Planning.tsx`,
`src/styles/layout.css`, `src/styles/screens.css`), using existing IPC commands with no
native-source changes:

- **Pillar 1 — Unified app shell, quiet WIP header pill & sidebar hierarchy:** Collapsed the
  top Inbox capture bar behind the `+ Quick capture Ctrl+N` header toggle on all non-capture
  screens (`Today`, `Plan day`, `Projects`, `Daily review`, `Weekly review`, `Planning
  settings`, `Manage groups`, `Backup & restore`, and historical views `Completed`, `Archived`,
  `Trash`) while keeping `#task-title` mounted for `Ctrl+N` / `Escape` and drafts. Replaced
  the noisy full-width global WIP line with a compact header `WIP N / M` pill shown only on
  active task and review views (retaining exact screen-reader and S12 text inside `.sr-only`).
  Added quiet uppercase sidebar section kickers (`Tasks`, `Projects`, `Reviews`, `Library`,
  `Settings & data`), Today/Projects counts, and active emerald checkpoint dots on open Daily
  and Weekly reviews, with tightened desktop nav rhythm so all sidebar sections fit cleanly at
  900 px without scrolling.
- **Pillar 2 — Modernized Daily & Weekly Review (`Review.tsx`):** Upgraded to a 1440 px wide
  workspace with a sticky `320 px` right context rail (`Review progress` meter + `Finish`
  button + `Saved plan` with `Open Plan day`), a compact single-row checkpoint bar, step cards
  with completion checkmarks, an `.input-shell` step filter (preserving exact `Search review`
  and `Clear review search` button contracts), Cue GTD chips using `catalog`, and 2-tier
  primary/secondary candidate action bars separated by 12 px gaps (moving the first candidate
  from 605 px up to 321 px).
- **Pillar 3 — Unified 2-column directory & admin screens:** Replaced narrow nested containers
  and duplicate visible `h2` headings with balanced `1160 px` 2-column grids across `Projects`
  (health progress bars + stalled warning pills + `Manage projects` header shortcut), `Manage
  groups` (side-by-side Projects and Tags cards with visually clean `Rename`/`Remove` buttons
  retaining full `<span className="sr-only">` names for accessibility and native harnesses),
  `Planning settings` (`Advisory defaults` beside a live `How Cue uses these` reference card),
  and `Backup & restore` (`Portable backup` beside `Recovery copies`).
- **Pillar 4 — Harmonized Browse toolbar & metadata row:** Aligned `.toolbar` search/filter/sort
  heights with Today/Plan day and paired `.browse .list-heading h2` (`N matching tasks`) with
  the view helper on one compact `.browse-meta-row` while preserving every M2 selector.
- **Pillar 5 — Final Plan day polish:** Hid the duplicate `Plan day — date` subheading visually
  when hosted inside the shell (`inShell`, keeping `h2` focusable/accessible for native checks)
  and compressed redundant clean-state baseline prose visually until the draft becomes dirty
  (retaining all S12/S18 nodes in the DOM).

Verification (live WebView2 `rich` scenario + full frontend suite):

- Full frontend suite: 15 files / 318 tests passed (including new shell cohesion and Review
  GTD-chip/rail regressions); `tsc && vite build` passed cleanly.
- Live WebView2 audit across `1440×900` Light/Dark, `1024×768`, and `320×760` passed with 0
  console/CSP/network entries, 0 px horizontal overflow, 0 compact 44 px hit-area overlaps, and
  zero desktop sidebar scrolling at 900 px.
- The 17-step M2/M3 native DOM-contract rehearsal passed 17/17 with 0 console/CSP entries.

Evidence is retained in `files\ui-preview\shots\cohesion-after`.

### 11.12 Customer-focused validation errors & calm recovery cards (Option A)

Redesigned validation and error presentation across all 9 surfaces (`src/App.tsx`,
`src/components/CaptureBar.tsx`, `src/components/TaskEditor.tsx`,
`src/components/PlanningSettings.tsx`, `src/components/Groups.tsx`,
`src/components/BrowseControls.tsx`, `src/components/Planning.tsx`,
`src/components/Review.tsx`, `src/components/Backup.tsx`, `src/components/ui/Icon.tsx`,
`src/lib/tasks.ts`, `src/lib/m2.ts`, `src/styles/components.css`, `src/styles/layout.css`,
`src/styles/screens.css`):

- **Inline Quick Capture validation (zero layout jump):** Routed client/server title
  validation errors into `CaptureBar`'s caption row (`#field-error` with an error icon,
  replacing the passive hint while invalid and clearing on the next keystroke or task open)
  instead of raising a page-level crash banner with `Diagnostic ID` / `Write outcome`.
- **Inline duplicate-name handling in Manage groups:** Routed known `notCommitted`
  `NAME_CONFLICT` / `NAME_INVALID` / `NAME_TOO_LONG` save errors directly into `#group-error`
  beneath `#group-name` (no global crash banner or `Check operation` bar) and replaced
  `"Unicode normalization and case folding"` helper jargon with plain uniqueness copy.
- **Per-field error attachment & silent-error fixes:** Moved `#editor-field-error` in Task
  Details directly beneath the exact invalid field (Title, Notes, Blocking reason, Follow-up,
  Estimate, Deadline, or specific Checklist item) with `7.5rem` editor bottom scroll padding
  plus `scrollIntoView({ block: "nearest" })` so sticky `Save changes` never obscures it.
  Split Planning Settings validation into field-specific messages directly under each field;
  added `#planned-filter-error` to Browse's `Planned on` filter; merged Plan day's invalid
  date cue (suppressing the duplicate yellow banner), added live budget validation feedback,
  and linked `aria-invalid` / `aria-describedby` on the Quick estimate popover.
- **Customer-First Calm Recovery Cards (`Backup` & global storage errors):** Replaced heavy
  crimson-on-pink alert blocks with calm left-rail surface cards (`.calm-notice`) leading
  with a plain headline, data-safety reassurance, integrated action hierarchy, and collapsed
  `Support details` / `Technical details` disclosures (with a 1-click Copy button) keeping
  every diagnostic field intact in the DOM without overwhelming customers.

Verification (live WebView2 `rich` scenario + full frontend suite):

- Full frontend suite: 15 files / 320 tests passed (including new inline capture, group
  duplicate, per-field editor, Browse filter, and collapsed Backup support-details tests);
  `tsc && vite build` passed cleanly.
- Live WebView2 verification confirmed 0 px layout shift on Quick Capture (`yBefore: 239`,
  `yAfter: 239`), real SQLite `NAME_CONFLICT` inline routing on Manage groups, unobscured
  inline Task Details errors above sticky Save controls, 0 horizontal overflow, and 17/17
  M2/M3 DOM-contract rehearsal steps passing with 0 console/CSP entries.

Evidence is retained in `files\ui-preview\shots\validation-verify`.




