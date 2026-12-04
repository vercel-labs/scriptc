import { chmodSync, existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CompileRequestOptions } from "../compile-types.js";
import { finishObservedUnits } from "./finalize.js";
import type { UnitObservation } from "./types.js";

const saved = {
  dir: process.env["SCRIPTC_CACHE_DIR"],
  max: process.env["SCRIPTC_CACHE_MAX_MB"],
  noCache: process.env["SCRIPTC_NO_CACHE"],
};
const directories: string[] = [];
afterEach(() => {
  restore("SCRIPTC_CACHE_DIR", saved.dir);
  restore("SCRIPTC_CACHE_MAX_MB", saved.max);
  restore("SCRIPTC_NO_CACHE", saved.noCache);
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
function tempRoot(mode: number): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-units-finalize-"));
  directories.push(root);
  chmodSync(root, mode);
  return root;
}
/** A file much larger than the 1 MB cap, old enough to be the first evicted. */
function sentinel(root: string): string {
  const path = join(root, "sentinel.bin");
  writeFileSync(path, Buffer.alloc(2 * 1024 * 1024, 1));
  const old = new Date("2000-01-01T00:00:00Z");
  utimesSync(path, old, old);
  return path;
}
function observation(root: string): UnitObservation {
  return {
    entry: join(root, "main.ts"),
    files: [
      {
        file: join(root, "main.ts"),
        relative: "main.ts",
        packageName: "app",
        packageVersion: "1.0.0",
        packageRoot: root,
        digest: "0".repeat(64),
      },
    ],
    edges: [],
    lowering: {
      declarations: [],
      exports: [],
      generics: { functions: [], classes: [], demands: [] },
      inits: [],
      facts: {},
    },
    classes: [],
    runtimeFeatures: {},
  };
}
function options(root: string): CompileRequestOptions {
  return { outPath: join(root, "out"), outDir: root, optimization: "dev" };
}

test.skipIf(process.platform === "win32")(
  "a rejected shared cache root is never pruned",
  async () => {
    const root = tempRoot(0o777);
    const keep = sentinel(root);
    process.env["SCRIPTC_CACHE_DIR"] = root;
    process.env["SCRIPTC_CACHE_MAX_MB"] = "1";
    delete process.env["SCRIPTC_NO_CACHE"];
    await finishObservedUnits(observation(root), options(root), null, "linux");
    // Admission rejected the root, so the sweep must not have touched it even
    // though the file alone is over the cap and is the oldest entry.
    expect(existsSync(keep)).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "the admitted root is pruned and the stored unit entries survive",
  async () => {
    const root = tempRoot(0o700);
    const doomed = sentinel(root);
    process.env["SCRIPTC_CACHE_DIR"] = root;
    process.env["SCRIPTC_CACHE_MAX_MB"] = "1";
    delete process.env["SCRIPTC_NO_CACHE"];
    await finishObservedUnits(observation(root), options(root), null, "linux");
    expect(existsSync(doomed)).toBe(false);
    // The entries this build staged are protected, and the sweep ran on the
    // admitted root (proved by the sentinel's eviction).
    const unitDir = join(root, "units-v2");
    expect(existsSync(unitDir)).toBe(true);
  },
);
