import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { observeUnits, type UnitsHostContext } from "./observe.js";
import type { UnitObservation } from "./types.js";

const directories: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-units-observe-"));
  directories.push(root);
  return root;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test("two packages with identical files and dependencies keep separate store entries", () => {
  const storeRoot = tempRoot();
  const a = "/app/node_modules/a/index.ts";
  const b = "/app/node_modules/b/index.ts";
  const main = "/app/main.ts";
  const content = "d".repeat(64);
  const observation: UnitObservation = {
    entry: main,
    files: [
      {
        file: a,
        relative: "index.ts",
        packageName: "a",
        packageVersion: "1.0.0",
        packageRoot: "/app/node_modules/a",
        digest: content,
      },
      {
        file: b,
        relative: "index.ts",
        packageName: "b",
        packageVersion: "1.0.0",
        packageRoot: "/app/node_modules/b",
        digest: content,
      },
      {
        file: main,
        relative: "main.ts",
        packageName: "app",
        packageVersion: "1.0.0",
        packageRoot: "/app",
        digest: "e".repeat(64),
      },
    ],
    edges: [
      { from: main, to: a },
      { from: main, to: b },
    ],
    lowering: {
      declarations: [
        { file: a, module: "index.ts", name: "shared", kind: "function", facts: "{}" },
        { file: b, module: "index.ts", name: "shared", kind: "function", facts: "{}" },
      ],
      exports: [
        { file: a, module: "index.ts", names: ["shared"] },
        { file: b, module: "index.ts", names: ["shared"] },
      ],
      generics: { functions: [], classes: [], demands: [] },
      inits: [
        { file: a, module: "index.ts", name: "%init.1" },
        { file: b, module: "index.ts", name: "%init.2" },
      ],
      facts: {},
    },
    classes: [],
    runtimeFeatures: {},
  };
  const context: UnitsHostContext = {
    compilerIdentity: "c".repeat(64),
    target: "x86_64-unknown-linux-gnu",
    optimization: "dev",
    lowering: {},
    ffiDigest: null,
    environment: [],
    storeRoot,
  };
  const report = observeUnits(observation, context);
  expect(report.entries.map((entry) => entry.id).sort()).toEqual([
    "a@1.0.0",
    "app@1.0.0",
    "b@1.0.0",
  ]);
  // Identical relative path, content digest and dependencies; the unit
  // identity is the only difference and it must keep the keys apart.
  expect(new Set(report.entries.map((entry) => entry.key)).size).toBe(3);
  const stored = readdirSync(storeRoot).filter((name) => !name.startsWith("compiler-identity"));
  expect(stored).toHaveLength(3);
});
