import { expect, it } from "vitest";
import { resolve } from "node:path";
import { acceptanceBuild } from "./build-acceptance.mjs";

it("builds M3 with a distinct product, data identifier and target directory", () => {
  const { args, options } = acceptanceBuild(["--milestone-3"]);
  const config = JSON.parse(args[args.indexOf("--config") + 1]);
  expect(config.productName).toBe("Cue (Acceptance M3)");
  expect(config.identifier).toBe("local.cue.desktop.acceptance.m3");
  expect(config.app.windows[0].title).toBe("Cue (Acceptance M3)");
  expect(options.env.CARGO_TARGET_DIR).toBe(resolve("src-tauri", "target", "acceptance-m3"));
  expect(args).toContain("--no-bundle");
});

it("defaults to the current M3 identity without overwriting the old M1 target", () => {
  const { args, options } = acceptanceBuild([]);
  const config = args[args.indexOf("--config") + 1];
  expect(JSON.parse(config).identifier).toBe("local.cue.desktop.acceptance.m3");
  expect(options.env.CARGO_TARGET_DIR).toBe(resolve("src-tauri", "target", "acceptance-m3"));
});

it("refuses to rebuild the new schema under an identity holding historical M2 data", () => {
  expect(() => acceptanceBuild(["--milestone-2"])).toThrow("Refusing to build schema-v3 Cue under the historical M2 identity");
});

it.each([["--milestone-2", "--milestone-3"], ["--milestone-4"]])(
  "refuses ambiguous/unknown selection %j before building",
  (...flags) => {
    expect(() => acceptanceBuild(flags)).toThrow("Use --milestone-3");
  },
);
