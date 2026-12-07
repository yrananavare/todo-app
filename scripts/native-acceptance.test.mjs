import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";

vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal();
  const methods = { spawn: vi.fn(), spawnSync: vi.fn() };
  return { ...original, ...methods, default: { ...original.default, ...methods } };
});
vi.mock("node:fs", async importOriginal => {
  const original = await importOriginal();
  const methods = { existsSync: vi.fn(), mkdirSync: vi.fn(), readFileSync: vi.fn(), writeFileSync: vi.fn() };
  return { ...original, ...methods, default: { ...original.default, ...methods } };
});

const argv = process.argv;
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  process.argv = [argv[0], "native-acceptance.mjs", "cue.exe", "evidence"];
});
afterEach(() => { process.argv = argv; });

it.each(["Cue", "Cue (Development)", ""])("refuses product %j before launching or preparing data", async product => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: product, stderr: "" });
  await expect(import("./native-acceptance.mjs")).rejects.toThrow("Refusing to launch a non-acceptance executable");
  expect(spawnSync).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(existsSync).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it("fails closed when executable identity cannot be inspected", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 1, stdout: "", stderr: "Identity unavailable" });
  await expect(import("./native-acceptance.mjs")).rejects.toThrow("Couldn't verify the native build identity: Identity unavailable");
  expect(spawnSync).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it("retains the existing-data guard after verifying an acceptance build", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance)\r\n", stderr: "" });
  vi.mocked(existsSync).mockReturnValue(true);
  await expect(import("./native-acceptance.mjs")).rejects.toThrow("Refusing to use existing acceptance data");
  expect(spawnSync).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it.each(["Cue", "Cue (Development)", "Cue (Acceptance)"])("M2 harness refuses product %j without launch or filesystem preparation", async product => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: product, stderr: "" });
  await expect(import("./native-m2-acceptance.mjs")).rejects.toThrow("Refusing to launch a non-M2-acceptance executable");
  expect(spawn).not.toHaveBeenCalled();
  expect(existsSync).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it("M2 harness refuses existing data before evidence preparation", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance M2)", stderr: "" });
  vi.mocked(existsSync).mockReturnValue(true);
  await expect(import("./native-m2-acceptance.mjs")).rejects.toThrow("Refusing to change existing M2 acceptance data");
  expect(spawn).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it.each(["Cue", "Cue (Development)", "Cue (Acceptance)", "Cue (Acceptance M2)"])(
  "M3 harness refuses product %j without launch or filesystem preparation",
  async product => {
    vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: product, stderr: "" });
    await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Refusing to launch a non-M3-acceptance executable");
    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
  },
);

it("M3 harness fails closed when product inspection fails", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 1, stdout: "", stderr: "Identity unavailable" });
  await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Couldn't verify the native M3 acceptance identity");
  expect(spawn).not.toHaveBeenCalled();
  expect(existsSync).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it("M3 harness refuses existing data before preparing evidence", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance M3)\r\n", stderr: "" });
  vi.mocked(existsSync).mockReturnValue(true);
  await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Refusing to change existing M3 acceptance data");
  expect(spawn).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it("M3 harness refuses an existing evidence directory before reading the executable or preparing data", async () => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance M3)", stderr: "" });
  vi.mocked(existsSync).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Refusing to overwrite an existing evidence directory");
  expect(readFileSync).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(mkdirSync).not.toHaveBeenCalled();
});

it.each([null, {}, { identity: "local.cue.desktop.acceptance.m2" }])(
  "M3 harness rejects malformed/wrong-identity reopen evidence %j without preparing data",
  async previous => {
    process.argv.push("--reopen", "previous.json");
    vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance M3)", stderr: "" });
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify(previous));
    await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Reopen requires successful evidence");
    expect(existsSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
  },
);

it.each([[[]], [["bogus"]], [["measure", "measure"]]])(
  "M3 harness rejects missing, unknown or duplicate extension phases %j before any inspection",
  async phases => {
    process.argv.push("--extend", "previous.json", ...(phases.length ? [phases.join(",")] : []));
    await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Usage: node scripts\\native-m3-acceptance.mjs");
    expect(spawnSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
  },
);

it.each([null, {}, { identity: "local.cue.desktop.acceptance.m2" }])(
  "M3 harness rejects malformed/wrong-identity extension evidence %j without preparing data",
  async previous => {
    process.argv.push("--extend", "previous.json", "measure");
    vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "Cue (Acceptance M3)", stderr: "" });
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify(previous));
    await expect(import("./native-m3-acceptance.mjs")).rejects.toThrow("Extend requires successful evidence");
    expect(existsSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
  },
);
