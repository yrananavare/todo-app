import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const m2 = process.argv.slice(2).includes("--milestone-2");
const configuration = m2 ? JSON.stringify({
  productName: "Cue (Acceptance M2)",
  identifier: "local.cue.desktop.acceptance.m2",
  app: { windows: [{ label: "main", title: "Cue (Acceptance M2)", width: 1024, height: 768, minWidth: 640, minHeight: 480 }] },
}) : resolve(root, "src-tauri", "tauri.test.conf.json");
const result = spawnSync(process.execPath, [
  resolve(root, "node_modules", "@tauri-apps", "cli", "tauri.js"),
  "build", "--no-bundle", "--config", configuration,
], {
  cwd: root,
  env: { ...process.env, CARGO_TARGET_DIR: resolve(root, "src-tauri", "target", m2 ? "acceptance-m2" : "acceptance") },
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status === null) throw new Error(`Acceptance build terminated: ${result.signal}`);
process.exitCode = result.status;
