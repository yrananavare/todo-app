import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restoreFocus, returnFocusTo, trackFocus } from "./focus";

let stop: () => void;
beforeEach(() => {
  document.body.innerHTML = `<main><h1 tabindex="-1">Heading</h1><button id="a">A</button><button id="b">B</button></main>`;
  stop = trackFocus();
});
afterEach(() => { stop(); vi.useRealTimers(); });
const el = (id: string) => document.getElementById(id) as HTMLButtonElement;
const heading = () => document.querySelector("h1");

it("returns focus to the control that lost it when nothing else has focus", () => {
  el("a").focus(); el("a").blur();
  expect(document.activeElement).toBe(document.body);
  restoreFocus();
  expect(el("a")).toHaveFocus();
});
it("never steals focus from a control the user already moved to", () => {
  el("a").focus(); el("b").focus();
  restoreFocus();
  expect(el("b")).toHaveFocus();
});
it("hands focus to a usable dialog invoker at once and to the heading when the invoker is gone", () => {
  const b = el("b");
  returnFocusTo(b);
  expect(b).toHaveFocus();
  b.blur(); b.remove();
  returnFocusTo(b);
  expect(heading()).toHaveFocus();
});
it("keeps trying while the invoker is disabled and focuses it as soon as it is usable", () => {
  vi.useFakeTimers();
  const b = el("b"); b.disabled = true;
  returnFocusTo(b);
  vi.advanceTimersByTime(500);
  expect(document.body).toHaveFocus();
  b.disabled = false;
  vi.advanceTimersByTime(150);
  expect(b).toHaveFocus();
});
it("falls back to the heading when the invoker stays disabled for too long", () => {
  vi.useFakeTimers();
  const b = el("b"); b.disabled = true;
  returnFocusTo(b);
  vi.advanceTimersByTime(10_500);
  expect(heading()).toHaveFocus();
  b.disabled = false;
  vi.advanceTimersByTime(500);
  expect(heading()).toHaveFocus();
});
it("stops waiting once the user moves focus or interacts", () => {
  vi.useFakeTimers();
  const [a, b] = [el("a"), el("b")];
  b.disabled = true;
  returnFocusTo(b);
  a.focus(); b.disabled = false;
  vi.advanceTimersByTime(300);
  expect(a).toHaveFocus();
  a.blur(); b.disabled = true;
  returnFocusTo(b);
  document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  b.disabled = false;
  vi.advanceTimersByTime(300);
  expect(document.body).toHaveFocus();
});
it("restores the remembered control once a still-disabled control is enabled again", () => {
  vi.useFakeTimers();
  const a = el("a");
  a.focus(); a.blur(); a.disabled = true;
  restoreFocus();
  expect(document.body).toHaveFocus();
  a.disabled = false;
  vi.advanceTimersByTime(150);
  expect(a).toHaveFocus();
});
