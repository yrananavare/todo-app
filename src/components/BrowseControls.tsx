import { useRef, useState, type RefObject } from "react";
import { deadlineLabels, filterCount, historicalView, isFiltered, openOnlyView } from "../lib/browse";
import { importances, statuses, statusLabel, validDate, type Catalog, type EditableTask, type Query } from "../lib/m2";
import { Icon } from "./ui/Icon";
import { Select } from "./ui/Select";

type Props = {
  query: Query;
  catalog: Catalog | null;
  today: string;
  frozen: boolean;
  searchDisabled: boolean;
  searchDraft: string;
  searchInput: RefObject<HTMLInputElement | null>;
  searchComposing: RefObject<boolean>;
  plannedDateInput: string | null;
  onSearchInput: (value: string) => void;
  onSearchCompositionStart: () => void;
  onSearchCompositionEnd: (value: string) => void;
  onSearchSubmit: () => void;
  onSearchClear: () => void;
  onSearchAll: () => void;
  onQuery: (patch: Partial<Query>) => void;
  onPlannedInput: (value: string | null) => void;
  onClearFilters: () => void;
  onClearAll: () => void;
  onRefresh: () => void;
};

type FilterChip = { key: string; label: string; remove: () => void };

function activeChips(query: Query, catalog: Catalog | null, onQuery: Props["onQuery"], onPlannedInput: Props["onPlannedInput"]): FilterChip[] {
  const chips: FilterChip[] = [];
  if (query.status) chips.push({ key: "status", label: `Status: ${statusLabel[query.status]}`, remove: () => onQuery({ status: null }) });
  if (query.importance) chips.push({ key: "importance", label: `Importance: ${query.importance}`, remove: () => onQuery({ importance: null }) });
  if (query.due !== "any") chips.push({ key: "due", label: `Deadline: ${deadlineLabels[query.due]}`, remove: () => onQuery({ due: "any" }) });
  if (query.workModes?.length) chips.push({ key: "mode", label: `Work mode: ${query.workModes.join(", ")}`, remove: () => onQuery({ workModes: [] }) });
  if (query.planned && query.planned.kind !== "any") {
    chips.push({ key: "planned", label: `Plan: ${query.planned.kind === "on_date" ? query.planned.date : query.planned.kind.replaceAll("_", " ")}`,
      remove: () => { onPlannedInput(null); onQuery({ planned: { kind: "any" } }); } });
  }
  if (query.followUp && query.followUp !== "any") chips.push({ key: "follow", label: `Follow-up: ${query.followUp}`, remove: () => onQuery({ followUp: "any" }) });
  if (query.filterProjectId) {
    const name = query.filterProjectId === "none" ? "No project" : catalog?.projects.find(g => g.id === query.filterProjectId)?.name ?? "Removed project";
    chips.push({ key: "project", label: `Project: ${name}`, remove: () => onQuery({ filterProjectId: null }) });
  }
  for (const id of query.tagIds) {
    chips.push({ key: `tag-${id}`, label: `Tag: ${catalog?.tags.find(g => g.id === id)?.name ?? "Removed tag"}`,
      remove: () => onQuery({ tagIds: query.tagIds.filter(value => value !== id) }) });
  }
  return chips;
}

/** Search, filters button, sort and refresh in one toolbar; active filters as removable chips; the full filter set in an inline panel that stays mounted. */
export function BrowseControls(p: Props) {
  const { query, catalog, frozen } = p;
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const count = filterCount(query);
  const chips = activeChips(query, catalog, p.onQuery, p.onPlannedInput);
  const deadlineChoices: Query["due"][] = ["any", historicalView(query.view) ? "past" : "overdue", "today", "future", "next_seven", "later", "none"];
  const sortHelp = query.view === "upcoming" ? "upcoming-sort-help" : query.view === "waiting" ? "waiting-sort-help" : undefined;

  return <>
    <div className="toolbar">
      <form className="search-form" role="search" onSubmit={e => { e.preventDefault(); p.onSearchSubmit(); }}>
        <label className="sr-only" htmlFor="task-search">Search title or notes in this view</label>
        <div className={p.searchDraft ? "search-field input-shell has-text" : "search-field input-shell"}>
          <Icon name="search" />
          <input id="task-search" ref={p.searchInput} dir="auto" value={p.searchDraft} placeholder="Search this view" disabled={p.searchDisabled}
            onChange={e => p.onSearchInput(e.target.value)}
            onCompositionStart={p.onSearchCompositionStart} onCompositionEnd={e => p.onSearchCompositionEnd(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === "Enter" && (e.nativeEvent.isComposing || p.searchComposing.current || e.keyCode === 229)) e.preventDefault(); }} />
          <button type="button" className="icon subtle compact clear-search" aria-label="Clear search" disabled={frozen} onClick={p.onSearchClear}><Icon name="close" /></button>
          <button type="submit" className="compact search-submit" disabled={p.searchDisabled}>Search</button>
        </div>
        <button type="button" className="subtle search-all" disabled={frozen} onClick={p.onSearchAll}>Search all tasks</button>
      </form>
      <button ref={toggle} type="button" className="filters-toggle" aria-expanded={open} aria-controls="filter-panel" onClick={() => setOpen(!open)}>
        <Icon name="filter" />Filters{count > 0 && <>{" "}<span className="count-badge">{count}</span></>}
      </button>
      <label className="sort-field"><span>Sort</span>
        <Select disabled={frozen || query.view === "upcoming" || query.view === "waiting"} aria-describedby={sortHelp}
          value={query.sort} onChange={e => p.onQuery({ sort: e.target.value as Query["sort"] })}>
          <option value="newest">Newest captured</option><option value="oldest">Oldest captured</option><option value="due">Due date</option>
          <option value="importance">Importance</option><option value="title">Title</option><option value="follow_up">Follow-up date</option><option value="progress">Last meaningful progress</option></Select></label>
      <button type="button" className="icon subtle" title="Refresh" disabled={frozen} onClick={p.onRefresh}><Icon name="refresh" /><span className="sr-only">Refresh</span></button>
    </div>
    {(chips.length > 0 || isFiltered(query) || !!p.searchDraft) && <div className="query-row">
      {chips.map(chip => <button key={chip.key} type="button" className="chip-button" disabled={frozen} aria-label={`Remove filter: ${chip.label}`} onClick={chip.remove}>
        <bdi>{chip.label}</bdi><Icon name="close" /></button>)}
      <button type="button" className="subtle compact" disabled={frozen} onClick={p.onClearAll}>Clear search and filters</button>
    </div>}
    <div className="filter-panel filters card" id="filter-panel" hidden={!open}
      onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); toggle.current?.focus(); } }}>
      {query.view !== "inbox" && query.view !== "waiting" && query.view !== "someday" && <label>Work mode<Select disabled={frozen} value={query.workModes?.[0] ?? ""}
        onChange={e => p.onQuery({ workModes: e.target.value ? [e.target.value as EditableTask["workMode"]] : [] })}>
        <option value="">All work modes</option><option value="active">Active</option><option value="waiting">Waiting</option><option value="someday">Someday</option></Select></label>}
      <label>Planned date filter<Select disabled={frozen} value={query.planned?.kind ?? "any"} onChange={e => {
        const kind = e.target.value as NonNullable<Query["planned"]>["kind"];
        if (kind === "on_date") { p.onPlannedInput(p.today); p.onQuery({ planned: { kind, date: p.today } }); }
        else { p.onPlannedInput(null); p.onQuery({ planned: { kind } }); }
      }}><option value="any">Any plan assignment</option><option value="unplanned">Unplanned</option><option value="before_today">Before today</option>
        <option value="today">Today</option><option value="after_today">After today</option><option value="on_date">On a date</option></Select></label>
      {query.planned?.kind === "on_date" && (() => {
        const invalidPlanned = p.plannedDateInput !== null && !validDate(p.plannedDateInput);
        return <label>Planned on (YYYY-MM-DD, not deadline)<input type="text" inputMode="numeric" placeholder="YYYY-MM-DD" disabled={frozen}
          value={p.plannedDateInput ?? query.planned.date}
          aria-invalid={invalidPlanned}
          aria-describedby={invalidPlanned ? "planned-filter-error" : undefined}
          onChange={e => {
            const value = e.target.value; p.onPlannedInput(value);
            if (validDate(value)) p.onQuery({ planned: { kind: "on_date", date: value } });
          }} />
          {invalidPlanned && <span id="planned-filter-error" role="alert" className="field-error"><Icon name="error" /><span>Enter a real date in YYYY-MM-DD format.</span></span>}
        </label>;
      })()}
      {query.view === "waiting" && <label>Follow-up filter<Select disabled={frozen} value={query.followUp ?? "any"} onChange={e => p.onQuery({ followUp: e.target.value as Query["followUp"] })}>
        <option value="any">All follow-ups</option><option value="due">Due / overdue follow-up</option><option value="future">Future follow-up</option><option value="none">No follow-up date</option></Select></label>}
      <label>Status<Select disabled={frozen || query.view === "completed"} aria-describedby={query.view === "completed" ? "completed-status-help" : undefined}
        value={query.status ?? ""} onChange={e => p.onQuery({ status: e.target.value as Query["status"] || null })}>
        <option value="">{query.view === "completed" ? "Done only" : openOnlyView(query.view) ? "Any open status" : "Any status"}</option>
        {statuses.filter(s => query.view !== "completed" && (!openOnlyView(query.view) || s !== "done") && (query.view !== "someday" || s !== "in_progress"))
          .map(s => <option key={s} value={s}>{statusLabel[s]}</option>)}</Select></label>
      <label>Importance<Select disabled={frozen} value={query.importance ?? ""} onChange={e => p.onQuery({ importance: e.target.value as Query["importance"] || null })}>
        <option value="">Any importance</option>{importances.map(s => <option key={s}>{s}</option>)}</Select></label>
      <label>Project filter<Select disabled={frozen} value={query.filterProjectId ?? ""} onChange={e => p.onQuery({ filterProjectId: e.target.value || null })}>
        <option value="">Any project</option><option value="none">No project</option>
        {query.filterProjectId && query.filterProjectId !== "none" && !catalog?.projects.some(g => g.id === query.filterProjectId) &&
          <option value={query.filterProjectId}>Removed project - clear this filter</option>}
        {catalog?.projects.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></label>
      <label>Deadline<Select disabled={frozen} value={query.due} onChange={e => p.onQuery({ due: e.target.value as Query["due"] })}>
        {deadlineChoices.map(due => <option key={due} value={due}>{deadlineLabels[due]}</option>)}</Select></label>
      <fieldset className="tag-options" disabled={frozen}><legend>Tags (any selected tag)</legend>
        <div className="tag-grid">
          {catalog?.tags.map(g => <label key={g.id}><input type="checkbox" checked={query.tagIds.includes(g.id)}
            onChange={e => p.onQuery({ tagIds: e.target.checked ? [...query.tagIds, g.id] : query.tagIds.filter(id => id !== g.id) })} /><bdi>{g.name}</bdi></label>)}
          {query.tagIds.filter(id => !catalog?.tags.some(g => g.id === id)).map(id =>
            <label key={id}><input type="checkbox" checked onChange={() => p.onQuery({ tagIds: query.tagIds.filter(v => v !== id) })} />Removed tag - clear this filter</label>)}
        </div>
        {catalog?.tags.length === 0 && query.tagIds.length === 0 && <p className="helper">No tags yet.</p>}
      </fieldset>
      <div className="filter-actions"><button type="button" disabled={frozen} onClick={p.onClearFilters}>Clear filters</button></div>
    </div>
  </>;
}
