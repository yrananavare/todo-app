import { useEffect, useRef, useState } from "react";
import type { Settings } from "../lib/m3";
import type { M3Props } from "./Planning";

export function PlanningSettings(p: M3Props & { settings: Settings; epoch: string; onCancel: () => void }) {
  const [base, setBase] = useState({ settings: p.settings, epoch: p.epoch, generation: p.generation });
  const [focus, setFocus] = useState(String(p.settings.focusTarget));
  const [wip, setWip] = useState(p.settings.wipLimit?.toString() ?? "");
  const [stale, setStale] = useState(String(p.settings.staleAfterDays));
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const dirty = focus !== String(base.settings.focusTarget) || wip !== (base.settings.wipLimit?.toString() ?? "") || stale !== String(base.settings.staleAfterDays);
  const conflict = p.generation !== base.generation || p.epoch !== base.epoch;
  const reset = () => {
    setBase({ settings: p.settings, epoch: p.epoch, generation: p.generation });
    setFocus(String(p.settings.focusTarget)); setWip(p.settings.wipLimit?.toString() ?? ""); setStale(String(p.settings.staleAfterDays)); setError(""); setInvalidField(null); p.onDirty(false);
  };
  const edit = (set: (value: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setError(""); setInvalidField(null); };
  useEffect(() => { p.onDirty(dirty); }, [dirty]);
  useEffect(() => { p.onEditDraft?.(); }, [focus, wip, stale]);
  useEffect(() => { if (!dirty || saved) { reset(); setSaved(false); } }, [p.generation, p.epoch, saved]);
  const save = () => {
    if (p.frozen || conflict) return;
    const range = (s: string, min: number, max: number) => /^\d+$/.test(s) && Number.isInteger(Number(s)) && Number(s) >= min && Number(s) <= max;
    const invalid = !range(focus, 1, 99) ? "settings-focus" : wip !== "" && !range(wip, 1, 99) ? "settings-wip" : !range(stale, 0, 3650) ? "settings-stale" : null;
    if (invalid) { setInvalidField(invalid); setError("Enter focus 1–99, optional WIP 1–99, and stale days 0–3,650. Zero stale days turns highlighting off."); document.getElementById(invalid)?.focus(); return; }
    p.onMutation({ command: "save_planning_settings", request: { context: { operationId: crypto.randomUUID(), requestEpoch: base.epoch },
      expectedGeneration: base.generation, expectedRevision: base.settings.revision, focusTarget: Number(focus), wipLimit: wip === "" ? null : Number(wip), staleAfterDays: Number(stale) } },
      () => { p.onDirty(false); setSaved(true); setMessage("Planning settings saved on this device."); });
  };
  const saveRef = useRef(save); saveRef.current = save;
  const cancel = () => {
    if (p.frozen) return;
    if (dirty) p.confirm("Discard settings draft?", "Only acknowledged settings persist.", "Discard settings draft", () => { reset(); p.onCancel(); });
    else p.onCancel();
  };
  const cancelRef = useRef(cancel); cancelRef.current = cancel;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (p.active === false || e.isComposing || document.querySelector('dialog[open], [role="dialog"]')) return;
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "s") { e.preventDefault(); saveRef.current(); }
      if (e.key === "Escape") { e.preventDefault(); cancelRef.current(); }
    };
    document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
  }, [p.active]);
  return <section className="settings" aria-label="Planning settings"><h2>Planning settings</h2>
    <p className="helper">These are advisory preferences, not quotas. Changing them does not change task statuses or day budgets.</p>
    {conflict && <div className="notice warning"><h3>Settings or other data changed while you were editing.</h3>
      <p>Current saved values: focus {p.settings.focusTarget}, WIP {p.settings.wipLimit ?? "off"}, stale {p.settings.staleAfterDays} days.</p>
      <p>Your values: focus {focus}, WIP {wip || "off"}, stale {stale} days.</p>
      <button disabled={p.frozen} onClick={() => p.confirm("Use these reviewed current versions?", "Your draft remains. Save will use the displayed current settings and generation.", "Reapply reviewed settings draft",
        () => setBase({ settings: p.settings, epoch: p.epoch, generation: p.generation }))}>Review and reapply settings</button>
      <button disabled={p.frozen} onClick={() => p.confirm("Discard settings draft?", "Task content and budgets are unchanged.", "Reload saved settings", reset)}>Reload saved settings</button>
    </div>}
    <form className="card" onSubmit={e => { e.preventDefault(); save(); }}><fieldset disabled={p.frozen}>
      <legend>Advisory defaults</legend>
      <label htmlFor="settings-focus">Focus target (1–99)</label><input id="settings-focus" inputMode="numeric" value={focus} aria-invalid={invalidField === "settings-focus"} aria-describedby={invalidField === "settings-focus" ? "settings-error" : undefined} onChange={edit(setFocus)} />
      <label htmlFor="settings-wip">WIP warning limit (blank turns warning off)</label><input id="settings-wip" inputMode="numeric" value={wip} aria-invalid={invalidField === "settings-wip"} aria-describedby={invalidField === "settings-wip" ? "settings-error" : undefined} onChange={edit(setWip)} />
      <label htmlFor="settings-stale">Stale threshold in local calendar days (0 turns stale highlighting off)</label><input id="settings-stale" inputMode="numeric" value={stale} aria-invalid={invalidField === "settings-stale"} aria-describedby={invalidField === "settings-stale" ? "settings-error" : undefined} onChange={edit(setStale)} />
    </fieldset>
      <p className="helper">Meaningful progress: starting, reopening, checking an incomplete checklist item, completing, or explicitly marking progress. Cosmetic edits, planning, Waiting changes and review Keep do not reset age.</p>
      {dirty && <p className="draft-state">● Not saved</p>}{error && <p id="settings-error" role="alert" className="field-error">{error}</p>}
      <div className="actions"><button className="primary" disabled={p.frozen || conflict}>Save planning settings</button>
        <button type="button" disabled={p.frozen} onClick={cancel}>Cancel settings</button></div>
    </form><p role="status">{message}</p>
  </section>;
}
