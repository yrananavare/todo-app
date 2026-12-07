import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(import.meta.dirname, "..");
export function acceptanceBuild(args) {
  if (args.length > 1 || args.some(arg => !["--milestone-2", "--milestone-3"].includes(arg))) {
    throw new Error("Use --milestone-3, or no argument for the current M3 acceptance build");
  }
  if (args[0] === "--milestone-2") {
    throw new Error("Refusing to build schema-v3 Cue under the historical M2 identity. Use native:m3-test-build; preserve the original M1/M2 binaries and data.");
  }
  const productName = "Cue (Acceptance M3)";
  const configuration = JSON.stringify({
    productName,
    identifier: "local.cue.desktop.acceptance.m3",
    app: { windows: [{ label: "main", title: productName, width: 1024, height: 768, minWidth: 640, minHeight: 480 }] },
  });
  return {
    args: [
      resolve(root, "node_modules", "@tauri-apps", "cli", "tauri.js"),
      "build", "--no-bundle", "--config", configuration,
    ],
    options: {
      cwd: root,
      env: { ...process.env, CARGO_TARGET_DIR: resolve(root, "src-tauri", "target", "acceptance-m3") },
      stdio: "inherit",
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const build = acceptanceBuild(process.argv.slice(2));
  const result = spawnSync(process.execPath, build.args, build.options);
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`Acceptance build terminated: ${result.signal}`);
  process.exitCode = result.status;
}
