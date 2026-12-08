import { describe, expect, it } from "vitest";
import css from "./tokens.css?raw";

const read = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map(m => [m[1], m[2]]));
const lightBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
const darkBlock = /prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n {2}\}/.exec(css)?.[1] ?? "";
const light = read(lightBlock);
const dark = { ...light, ...read(darkBlock) };

const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

// [foreground, background, minimum ratio]: text 4.5:1; essential controls and focus 3:1.
const pairs: [string, string, number][] = [
  ["text", "canvas", 4.5], ["text", "surface", 4.5], ["text", "surface-hover", 4.5], ["text", "surface-selected", 4.5],
  ["muted", "canvas", 4.5], ["muted", "surface", 4.5], ["muted", "surface-hover", 4.5], ["muted", "surface-selected", 4.5], ["muted", "neutral-subtle", 4.5],
  ["accent", "canvas", 4.5], ["accent", "surface", 4.5], ["accent", "surface-selected", 4.5], ["accent", "accent-subtle", 4.5],
  ["on-accent", "accent", 4.5], ["on-accent", "accent-hover", 4.5], ["on-accent", "accent-pressed", 4.5],
  ["control", "surface", 3], ["control", "canvas", 3], ["control", "surface-hover", 3],
  ["focus", "surface", 3], ["focus", "canvas", 3], ["focus", "surface-selected", 3], ["focus", "surface-hover", 3],
  ["danger", "surface", 4.5], ["danger", "danger-subtle", 4.5], ["danger", "canvas", 4.5],
  ["warning", "surface", 4.5], ["warning", "warning-subtle", 4.5], ["warning", "canvas", 4.5],
  ["success", "surface", 4.5], ["success", "success-subtle", 4.5],
  ["info", "surface", 4.5], ["info", "info-subtle", 4.5],
];

describe("design token contrast (WCAG 2.2 AA)", () => {
  it("parses both themes", () => {
    expect(Object.keys(light).length).toBeGreaterThan(20);
    expect(Object.keys(read(darkBlock)).length).toBeGreaterThan(20);
  });

  it.each([["light", light], ["dark", dark]] as const)("meets the required ratio for every pair in the %s theme", (_name, theme) => {
    const failures = pairs.filter(([fg, bg, min]) => ratio(theme[fg], theme[bg]) < min)
      .map(([fg, bg, min]) => `${fg} on ${bg}: ${ratio(theme[fg], theme[bg]).toFixed(2)} < ${min}`);
    expect(failures).toEqual([]);
  });

  it("overrides every color role in the dark theme so no light value leaks through", () => {
    const overridden = read(darkBlock);
    const missing = Object.keys(light).filter(name => !(name in overridden));
    expect(missing).toEqual([]);
  });
});
