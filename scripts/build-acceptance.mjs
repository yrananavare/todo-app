import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const result = spawnSync(process.execPath, [
  resolve(root, "node_modules", "@tauri-apps", "cli", "tauri.js"),
  "build", "--no-bundle", "--config", resolve(root, "src-tauri", "tauri.test.conf.json"),
], {
  cwd: root,
  env: { ...process.env, CARGO_TARGET_DIR: resolve(root, "src-tauri", "target", "acceptance") },
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status === null) throw new Error(`Acceptance build terminated: ${result.signal}`);
process.exitCode = result.status;
