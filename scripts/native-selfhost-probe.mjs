#!/usr/bin/env node

/* The native compiler's self-host probe: build one program with the compiler
 * the build just produced, run it, and check the answer. The compiler's own
 * lowered code is what executes there, so a miscompile in the compiler shows
 * up here — as it did in #5174's property-bag analysis, which refused a class
 * with a nullable function field (SC3004) only when the compiler was built by
 * itself. Building the native compiler without compiling anything never
 * reaches that path. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2];
if (cli === undefined) {
  console.error("usage: native-selfhost-probe.mjs <native scriptc>");
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), "scriptc-native-selfhost-"));
try {
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  writeFileSync(
    join(dir, "probe.ts"),
    `class LazyValue {
  private provider: (() => Headers) | null
  constructor(provider?: () => Headers) { this.provider = provider ?? null }
  get headers(): Headers { return this.provider ? this.provider() : new Headers() }
}
const value = new LazyValue(() => new Headers({ probe: "2" }))
console.log(value.headers.get("probe"))
`,
  );
  const out = join(dir, "probe");
  const build = spawnSync(cli, ["build", join(dir, "probe.ts"), "-o", out], {
    encoding: "utf8",
    env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    timeout: 600_000,
  });
  if (build.status !== 0) {
    console.error(
      `native self-host probe: the compiler failed to build the probe\n${build.stderr ?? ""}`,
    );
    process.exit(1);
  }
  const run = spawnSync(out, [], { encoding: "utf8", timeout: 60_000 });
  if (run.status !== 0 || run.stdout.trim() !== "2") {
    console.error(
      `native self-host probe: the probe answered ${JSON.stringify(run.stdout ?? "")} (status ${run.status})\n${run.stderr ?? ""}`,
    );
    process.exit(1);
  }
  console.log("native self-host probe: ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
