---
description: Audit Cue's current design and functionality, then modernize its UI/UX into a polished modern task tracker without weakening its offline, durability or accessibility guarantees.
agent: agent
---

# Modernize Cue: audit first, then redesign

## Mission

You are a senior product designer and front-end engineer working in this repository.
**Cue** is a Windows-first, offline personal task manager (Tauri 2, React 19, TypeScript,
Rust, SQLite). It is robust and well tested, but it looks and behaves like a form-driven
utility rather than a modern task tracker.

1. **Audit** the current design and functionality end to end, with evidence.
2. **Redesign** the UI/UX so Cue feels like a modern task tracker: calm, fast, glanceable,
   keyboard-first, and polished in light, dark and high-contrast modes.
3. **Preserve every guarantee** under "Invariants". This is a presentation and interaction
   change, not an engine change.

Write the audit (Phase 1) and the design (Phase 2) before changing production code. Do not ask
questions the repository can answer; ask only at the Checkpoint or when an approval blocks you.

## Success looks like

- At 1024x768, Inbox with default filters shows at least 6 task rows without scrolling.
- Capture is one line tall by default and reachable with Ctrl+N on every screen.
- A row shows status, due/overdue, importance, project, checklist progress and
  Waiting/Someday/planned state in two lines or fewer, using chips and icons (never color alone).
- The default browse header is one row of controls (search, filters, sort). The remaining
  filters live in a panel, with removable chips for the active ones.
- A small, consistent component set (at most 4 button variants; one chip, notice, dialog, empty
  state and skeleton). Every color, space, radius and duration comes from a token.
- Light, dark and forced-colors modes are polished, and contrast is measured, not assumed.
- Motion is subtle (200 ms or less), starts only after a commit is confirmed, and is absent
  under reduced motion.
- No behavioral regressions: existing tests pass or are updated deliberately, and nothing under
  `src-tauri/` changes.

## Read first

- `README.md` (behavior, commands, architecture, privacy).
- `docs/milestone-3-requirements.md` (scope, decisions D01-D16, exclusions),
  `docs/milestone-3-design.md` (section 9 screens, 10 states S01-S18, 11 interaction and
  visual system), `docs/milestone-3-acceptance.md` (what is verified and still open) and
  `docs/milestone-3-preview.html` (a fictional, memory-only screen reference).
- Code map: `src/App.tsx` (one ~880-line component: shell, state machine, browse/list/filters,
  capture, dialogs); `src/components/` (`TaskEditor`, `Planning` = Today + Planner, `Review`,
  `PlanningSettings`, `Groups`, `Backup`, `PlanView`, `Modal`); `src/styles.css` (one global
  hand-written stylesheet; Tailwind 4 is imported but no utility classes are used); `src/lib/`
  (typed IPC adapters, validation, focus helpers); `src/**/*.test.*` and
  `scripts/native-*-acceptance.mjs` (unit tests and native harnesses).
- Screens: Today, Plan day, Inbox, All tasks, Upcoming, Waiting, Someday, Completed, Archived,
  Trash, project views, Projects, Manage groups, Daily review, Weekly review, Planning settings,
  Backup & restore, the task editor, and four modal dialogs.

## Invariants (do not weaken)

1. **Local only.** No accounts, network, telemetry, remote fonts/icons/images or AI. The
   production CSP in `src-tauri/tauri.conf.json` is `default-src 'self'`, `style-src 'self'`,
   `img-src 'self' asset:` (no `data:`). The dev CSP is looser and acceptance builds use the
   production one, so verify in an optimized build, not only `native:dev`. Ship icons as inline
   SVG/React components, and confirm Vite does not inline any asset as a `data:` URI.
2. **Engine and security boundary untouched.** No changes under `src-tauri/` (Rust, IPC contract,
   SQLite schema, capabilities, CSP) or to the backup format. Never loosen the CSP to make a
   design work. If the design seems to need a change, stop and propose it (category B below).
3. **Truthful, pessimistic saves.** Show "saved" only after the native commit. No optimistic
   complete/reorder/delete. Feel fast through truthful pending states (row-level "Saving...",
   prior list kept visible), never by faking success. Keep operation IDs, receipts, retry,
   unknown-outcome and conflict flows (design S04-S10). Progressive disclosure may shorten
   default copy; consequence and safety information must stay reachable by keyboard and
   screen reader.
4. **Guards and drafts.** Every navigation, including new entry points (command palette,
   breadcrumbs, row clicks), goes through `navigate()` and the dirty guard. Capture, task-editor
   and planner drafts stay independent. Today/Planner/Review stay mounted (hidden) while the
   editor is open.
5. **Date semantics.** Deadline, planned date and follow-up are distinct, date-only values: no
   time of day, reminders or time zones. Relative labels ("Today", "In 3 days") derive from
   `page.localDate`, not `Date.now()`, and the absolute date stays in text or the accessible name.
6. **Accessibility.** WCAG 2.2 AA (text 4.5:1, essential controls and focus 3:1). Every flow works
   keyboard-only. Nothing essential is hover-only or color-only. Keep `:focus-visible`, focus
   restore (`src/lib/focus.ts`, `Modal.tsx`, the `h1` with `tabIndex={-1}` on screen change) and
   one concise polite live announcement per outcome. Honor `prefers-color-scheme`,
   `forced-colors`, `prefers-reduced-motion`, 200% zoom, 320 CSS px reflow and the 640x480
   minimum window. Reordering keeps labelled Move up/Move down (no drag-only). Hit areas stay
   at least 44 px unless the user approves otherwise.
7. **Text input.** Keep IME-safe capture/search (composition handling), `dir="auto"` and `<bdi>`
   for RTL and mixed text, literal Unicode titles, and the existing length limits and counters.
8. **Shortcuts.** Keep Ctrl+N (capture), Ctrl+F (scoped search), Ctrl+S (save the active
   editor/planner/settings) and Escape (safe cancel). New in-app shortcuts must be discoverable
   and non-conflicting; no global OS shortcuts.
9. **Scope exclusions** (requirements section 2). No recurring tasks, reminders or notifications,
   timers or time tracking, calendar/time-block scheduling, dependency graphs, nested subtasks,
   sync, collaboration, integrations, AI, productivity scores/streaks/quotas, custom window
   chrome or dashboards. Keep the name **Cue**, its Windows identifiers and the native title bar.
10. **Performance.** Do not regress typing latency in capture/search or the 10,000-task
    scenario. Keep 100-row pagination with honest totals ("N matching", "Load N more (M
    remaining)"). `App` re-renders on every `update()`, so memoize row components and keep
    per-row DOM light (consider `content-visibility: auto`).
11. **Test and harness contracts.** The unit tests and `scripts/native-m3-acceptance.mjs` depend
    on ids, classes, accessible names and copy, for example `#task-title`,
    `.capture button[type=submit]`, `.sidebar nav button`, `.browse[aria-busy]`,
    `[data-task-id] .title-button`, `.editor`, `#edit-estimate`, `.metadata dt`, `.planner`,
    `#plan-budget`, `.planning-summary`, `.plan-entries > li`,
    `.review-steps button[aria-current=step]`, `.import-preview fieldset`, `.backup-result`,
    `dialog[open]` button text, and names like `Complete <title>` / `Reopen <title>`. Keep each
    hook, or update the tests and harness in the same change.
12. **Approvals.** Do not install system prerequisites, publish, push or open PRs without
    explicit approval (README). Commit only if asked.

**Supersession.** D16 and design section 11 say to keep the established visual system. The user
has now explicitly asked for a modern redesign, so that supersedes only the *visual* parts
(palette, type, spacing, radii, layout). Every non-visual obligation in sections 10 and 11 stays.
Record this in the design doc.

## Phase 0 - Baseline

1. In PowerShell use `npm.cmd`: `npm.cmd ci`, `npm.cmd run typecheck`, `npm.cmd test`,
   `npm.cmd run build`. Record the results. If Node, Rust, MSVC or WebView2 is missing, say so;
   installing system prerequisites needs approval.
2. Get the real UI on screen. Prefer `npm.cmd run native:dev` (isolated dev data identity).
   `npm.cmd run dev` alone cannot reach Tauri IPC. For fast iteration without the native shell
   you may add a dev-only entry that mocks IPC (for example `@tauri-apps/api/mocks` with the
   fixtures in `src/test/m3Fixtures.ts`), kept out of the production bundle. It never replaces
   native verification.
3. Seed representative data: 0, 1, 30 and 1,000+ tasks; long, RTL, emoji and CJK titles; overdue,
   today and future deadlines; every status, importance and work mode; archived and trashed
   tasks; projects and tags; a day over capacity and one with unknown estimates; an open review;
   and the error, conflict and unknown-outcome states. For volume, generate a synthetic backup
   (`docs/backup-format.md`, `docs/cue-backup-v2.schema.json`) and restore it into the isolated
   dev identity, never into normal-use data.
4. Capture "before" screenshots of every screen in light and dark at 1024x768 and 640x480, plus
   forced colors and 200% zoom for Inbox, the editor and Today. Keep them outside the repo
   unless asked to commit them.

## Phase 1 - Audit (no production-code changes) -> `docs/ui-audit.md`

### 1A Functionality inventory

One row per capability: entry points, IPC command(s), covering tests, whether it works (you
exercised it), and issues or friction. Cover capture; browse, search, filter, sort and
pagination; the task editor (fields, checklist, completion consent); archive, trash, restore and
undo; projects and tags; Today and Plan day (capacity, focus, WIP, carryovers); Waiting and
Someday; progress and stale rules; daily and weekly reviews including resume; planning settings;
backup export/import (Merge, Replace, recovery copies); the close guard; shortcuts; date
rollover; and the error, conflict and unknown-outcome paths. Exercise the flows rather than
inferring from code. Report defects; fix only those that block or are tightly coupled to the
redesign, and backlog the rest.

### 1B Design audit

Rate each area Good / Needs work / Poor, with evidence (file:line or screenshot): visual identity
and tokens; typography; spacing and density; navigation and information architecture; capture;
task-row anatomy; search and filtering; editor and forms; Today and planning; reviews; feedback,
status and errors; empty and loading states; motion; responsive behavior; accessibility; copy
and tone; CSS and component architecture.

Starting observations - verify, do not trust:

- **Navigation** (`App.tsx`, `aside.sidebar`): one flat list (Today, eight views, Projects, then
  a button per project), then a second list mixing Daily/Weekly review, Planning settings,
  Manage groups and Backup & restore. No icons, grouping or collapse.
- **Capture and WIP**: the full "Add to Inbox" form (label, input, button, counter, two helper
  lines) and the global WIP sentence render above every screen, including Plan day, Settings and
  Backup.
- **Browse**: always shows search plus three buttons, 6-9 filter controls, a tags fieldset,
  "Clear search and filters", "Clear filters" and "Refresh". Check where the first row lands at
  1024x768.
- **Rows**: a text "Complete"/"Done" button instead of a checkbox or circle; the title is a text
  button; up to three muted 14 px meta lines, including `Work mode: active` and
  `Estimate unknown` on every row and raw ISO dates; status, importance and mode have no visual
  encoding.
- **Editor** (`TaskEditor.tsx`): one long single-column form with many helper paragraphs and typed
  `YYYY-MM-DD` inputs; the conflict view dumps two `JSON.stringify` blobs; below 1100 px the
  editor replaces the list (`.workspace-grid.has-editor .browse { display: none }`).
- **Today/Plan** (`Planning.tsx`): capacity, focus and WIP are sentences in `.planning-summary`;
  the seven sections are toggle buttons (`aria-pressed`); a focus pick is bold text.
- **Visual system** (`styles.css`): one ~13 KB global stylesheet with element selectors; every
  button shares one 44 px outlined look (primary and danger differ only by color); one accent
  plus error/warning only; no icons, skeletons, success/info colors, elevation or motion
  tokens; spacing and type are literals, not tokens.
- **Feedback**: status is one text line (`.save-status`); loading is plain text ("Opening your
  tasks...").
- **Architecture**: `App.tsx` mixes the state machine and presentation in one component, which
  makes UI change risky; `TaskList.tsx` and `CloseGuard.tsx` appear unreferenced (confirm
  repo-wide).

### 1C Modern-capability gap analysis

Compare with what users expect from modern task apps (for example Microsoft To Do, Todoist,
Things, TickTick, Linear; Fluent 2 for a Windows-native feel). Classify every gap:

- **A - design only**: presentation or interaction over existing data and commands. Do it.
- **B - needs a new IPC command, domain change or persisted UI preference.** List it with
  rationale and effort. Do not implement without approval.
- **C - excluded** by requirements section 2. Do not implement; note it for the roadmap.

Evaluate at least: relative-date chips and a date picker (typed `YYYY-MM-DD` must keep working);
grouped, collapsible icon navigation; sticky quick-add; hover/focus quick actions limited to
existing commands (complete/reopen, activate/resolve waiting, archive/restore, open editor or
planner); a board grouped by status or work mode (must keep honest totals and pagination); a
Ctrl+K command palette routed through `navigate()`; a manual theme/density override (B);
quick-add syntax (B/C, because capture is title-only by D01); drag reordering (only with the
keyboard alternative); recurring tasks, reminders and calendar views (C).

Deliver severity-ranked findings (S1 blocks or misleads, S2 major friction, S3 polish), the A/B/C
table, and the decisions needed.

## Checkpoint - decisions

Ask the user (with your question tool, if you have one) to confirm these. If you cannot ask or
are running unattended, proceed with the defaults and record them in the design doc.

1. **Visual direction.** Default: a calm, Fluent-inspired neutral canvas; one accent that evolves
   the current green; Segoe UI Variable with a Segoe UI fallback (local fonts only); light/dark
   from the OS.
2. **Control size.** Default: keep 44 px hit areas, and get a denser look through padding and
   layout rather than smaller targets.
3. **Category B items.** Default: none approved.
4. **Board view.** Default: not in this pass; report a recommendation.
5. **Styling approach.** Default: tokens as CSS custom properties in a small set of imported
   stylesheets (or Tailwind v4 `@theme`). Choose one and do not mix.

## Phase 2 - Design -> `docs/ui-modernization.md`

Use tables over prose. Include: principles; tokens (color roles for light, dark and forced
colors with measured contrast, type scale, spacing, radii, elevation, motion); the inline-SVG
icon set; component specs; a before/after for every screen above at wide and narrow widths plus
the S01-S18 states; interaction rules; the slice plan; a decision log (including the D16
supersession); and risks. You may prototype key screens as a static HTML file under `docs/`
(like the M3 preview) before porting them.

Hypotheses to validate - adopt, adapt or reject each, with a reason:

- **Shell**: a grouped, collapsible icon+label sidebar (Today, Inbox, Upcoming, Waiting, Someday,
  All tasks | Projects | Review: Daily, Weekly | Library: Completed, Archived, Trash | footer:
  Planning settings, Manage groups, Backup & restore); counts as badges; a header with the view
  title and context actions; "On this device" as a quiet status chip.
- **Capture**: a compact one-line bar on every screen (D01), with the counter and helper copy
  revealed on focus, near the limit or on error.
- **Task row**: a leading circular complete control (names stay `Complete <title>` /
  `Reopen <title>`); the title; one chip row for due (relative plus absolute, overdue shown with
  icon and text), importance, project, tags, checklist `2/5`, estimate, Waiting/Someday and
  planned date; quick actions on hover and focus-within; completed styling only after the commit
  is confirmed.
- **Filters**: search always visible; a Filters button opens a panel; active filters as removable
  chips; one Clear; a compact Sort; every query rule preserved (view-specific rules in
  `changeQuery`, removed project/tag handling).
- **Detail**: a right-side pane on wide windows, full width with Back on narrow ones; sections for
  title and notes, status and priority, schedule (deadline, planned, follow-up, estimate),
  organize (project, tags), checklist, and lifecycle and metadata; sticky Save/Cancel with a
  dirty indicator; the conflict view becomes a field-by-field "saved vs your draft" comparison
  with the raw JSON behind a disclosure.
- **Today**: capacity, focus and WIP as meters with text equivalents (`<meter>` or a segmented
  bar; unknown estimates stay unknown, no "safe" claims); focus picks as a distinct group;
  Ready, Waiting and Completed as sections; carryovers, deadlines and follow-ups in a collapsible
  attention area.
- **Reviews**: a visible progress stepper, one candidate at a time with a clear primary action,
  an honest completion summary, never a score.
- **States**: skeletons that never imply "empty"; empty states with one next action; one notice
  component for errors, warnings and info; keep the polite live region.

## Phase 3 - Implement in vertical slices

Each slice leaves `npm.cmd run typecheck`, `npm.cmd test` and `npm.cmd run build` green.

0. Foundation: tokens, base elements, icons, primitives (Button, Chip, Notice, EmptyState,
   Skeleton), token-pair contrast check.
1. Shell: sidebar, header, quick-add, status region; keep focus management.
2. Task list: row, section headers, filter panel and chips, pagination footer, empty/loading.
3. Detail/editor: sections, date affordances, conflict comparison.
4. Today and Plan day.
5. Reviews and Planning settings.
6. Groups, Projects, Backup & restore, dialogs and notices.
7. Polish: motion, density, dark and forced-colors pass, remove confirmed dead code.

Rules:

- Extract presentational components from `App.tsx` (props in, events out). Do not restructure the
  state machine (`refresh`, `execute`, `settle`, `navigate`, the dirty guard).
- Prefer zero new runtime dependencies. If one is justified: bundled, permissively licensed,
  size reported.
- No inline `<style>` elements, remote URLs or `data:` assets. Check the production bundle.
- Keep stable test hooks or update tests and harness in the same slice. Add a few focused tests
  for new logic and components (for example the relative-date labeler and a token-pair contrast
  check); do not duplicate coverage.
- If time runs out, stop after a finished slice with a handoff note, not a half-migrated UI.

## Phase 4 - Verify

- `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run build` (record the bundle size before and
  after). `src-tauri/` is unchanged, so Rust tests are optional.
- Native: `npm.cmd run native:dev`, then the optimized acceptance build and harness
  (`npm.cmd run native:m3-test-build`, then `npm.cmd run native:m3-test -- <exe> <new evidence
  directory>`) because the CSP differs. The harness refuses existing roots; never delete user
  data directories to make it run - ask.
- Visual matrix: every screen x light/dark/forced colors x 1024x768, 640x480, 1600 wide, 200%
  zoom and 320 CSS px; empty, 1, 30 and 1,000+ tasks; long, RTL, emoji and CJK titles; and the
  error, conflict and unknown-outcome states.
- Keyboard-only walkthrough of every flow, the Ctrl+N/F/S/Escape shortcuts, and focus returning
  to the invoker after dialogs and editor close.
- A contrast table for every token pair used (AA). Narrator and the manual Windows
  accessibility/theme/window gates stay manual: list them as open instead of claiming a pass.
- Performance: before/after typing latency in capture and search, and a 10,000-task list.
- Docs: update README mentions that change (navigation labels, shortcuts), add the new docs, and
  record redesign evidence in `docs/ui-modernization.md`. Do not edit earlier milestone evidence
  tables to claim new passes.

## Lessons from the first run (apply them)

- **Hook diff, not a hunch.** Extract every class, id, label and text the three
  `scripts/native-*.mjs` files use. Count how many elements declare each at HEAD and now; any drop
  is a candidate regression (the first pass missed `.lifecycle-label` "Archived", the text of
  `.complete-control` and Refresh, and the `.filters` wrapper). Check a failing hook against HEAD
  before blaming the redesign: some assertions in the historical M1/M2 scripts were already stale.
- **Rehearse what you cannot run.** If the native harnesses cannot run (they share identities,
  ports and native file dialogs with the acceptance builds), replay their selectors and helpers
  (`click`, trusted mouse clicks with hit testing, `fill`) in the optimized preview app on
  realistic data, and report it as a rehearsal, not an acceptance run.
- **Same session, same environment.** Pixel diffs only mean something inside one environment.
  Record `devicePixelRatio`, the WebView2 version and the OS reduced-motion setting per capture,
  and re-capture the HEAD baseline in the session you compare in. Force media emulation
  explicitly (`reduce` and `no-preference`): clearing it falls back to the OS setting, which a
  remote session may have switched on.
- **Reduced motion needs `::backdrop`.** `*, *::before, *::after` does not match a dialog's
  `::backdrop`. Add it and verify with an A/B of computed `animation-name` values.
- **Rebuild before you verify.** A production exe embeds the frontend. Rebuild after the last
  markup or CSS edit, never edit `src/` while a multi-scenario capture runs (it can trigger a
  rebuild), and take the final matrix, rehearsal and performance numbers from that one build.
- **Measure cost per keystroke, not frame latency.** `Performance.getMetrics` deltas (task, script,
  layout) are stable; double-`requestAnimationFrame` latency is noisy. Extra DOM per row costs
  layout at 1,000+ rows: `content-visibility: auto` on rows after the first 30 kept typing flat.
- **Audit geometry, not just looks.** Adjacent compact icon buttons with enlarged hit areas can
  overlap, so the edge of one fires its neighbour. Sample points inside every visible control on
  every screen and viewport (`elementFromPoint` must return the control or its label), and prove
  the audit has teeth by re-introducing the defect and watching it fail.
- **Sticky bars need `scroll-padding`.** A sticky or fixed bar must be matched by
  `scroll-padding-block-start/end` (WCAG 2.2 SC 2.4.11), or focus scrolls a control underneath
  it. Verify with real Tab and Shift+Tab key events, checking the focused control's centre at
  every stop, and check that sticky really sticks (an `overflow: hidden` ancestor disables it).
- **Hiding or overlaying a focused thing needs focus code.** A button hidden by CSS when its
  field is empty (Clear search) drops focus to `body`: move focus first. An overlay such as the
  narrow-window menu closes on Escape and when focus leaves it.
- **Responsive overrides go last.** A media-query block placed before the rule it overrides loses
  on source order or specificity without any error; put it at the end of the file.

## Definition of done

- [ ] `docs/ui-audit.md` and `docs/ui-modernization.md` exist, with the decision log and the
      A/B/C backlog.
- [ ] Every "Success looks like" item is met, or has a documented, approved deviation.
- [ ] Typecheck, unit tests and the production build pass; every test changed because of
      intentional markup changes is listed.
- [ ] Nothing changed under `src-tauri/`; no new network use, remote asset, `data:` asset or
      telemetry.
- [ ] All invariants hold, shown by evidence rather than assertion.
- [ ] Every native-harness hook is diffed against HEAD, listed as kept, restored or deliberately
      changed, and rehearsed where the harness itself cannot run.
- [ ] Interaction geometry is audited (stolen clicks, sticky bars against scroll-padding) and
      keyboard focus is walked with real key events at 320 px and at a wide window.
- [ ] Before/after screenshots and the visual matrix are referenced.
- [ ] Anything not run (native harness, Narrator, x64 performance) is listed as open.

## Final report (under 400 words, in chat)

What changed per slice; decisions and deviations (including defaults assumed); commands run with
results; where the evidence is; open or unverified items; the B/C backlog; risks and follow-ups.
