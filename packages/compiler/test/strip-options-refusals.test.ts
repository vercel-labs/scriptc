// stripTypeScriptTypes folds its options from the literal at build time, so
// Node's Get through the options object — including an inherited option and a
// getter that runs when it is read — cannot be reproduced when the object
// computes the answer. Those calls refuse at the call instead of stripping
// past a value Node would have honored: an inherited `__proto__` getter, an
// own getter, a prototype the program computes, runtime options, and
// transform mode (which re-prints through SWC's code generator). The
// options an object literal chain does answer are differential cases in
// tests/corpus/module-strip-types-options-chain.
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const execFileAsync = promisify(execFile);

const ATTEMPTS: readonly (readonly [label: string, call: string])[] = [
  [
    "inherited-getter",
    'stripTypeScriptTypes("const x: number = 1;", { __proto__: { get mode() { return "strip"; } } })',
  ],
  [
    "own-getter",
    'stripTypeScriptTypes("const x: number = 1;", { get mode() { return "strip"; } })',
  ],
  ["runtime-prototype", 'stripTypeScriptTypes("const x: number = 1;", { __proto__: proto })'],
  ["runtime-options", 'stripTypeScriptTypes("const x: number = 1;", options)'],
  [
    "transform",
    'stripTypeScriptTypes("const x: number = 1;", { __proto__: { mode: "transform" } })',
  ],
];

test("stripTypeScriptTypes refuses an options answer it cannot fold", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-strip-options-refusals-"));
  const entry = join(outDir, "main.cjs");
  writeFileSync(
    entry,
    [
      'const { stripTypeScriptTypes } = require("node:module");',
      'const proto = { mode: "transform" };',
      'const options = { mode: "strip" };',
      "const attempt = (label, run) => {",
      '  try { run(); console.log(label, "returned"); } catch (error) { console.log(label, error.name, error.message); }',
      "};",
      ...ATTEMPTS.map(([label, call]) => `attempt(${JSON.stringify(label)}, () => ${call});`),
      "",
    ].join("\n"),
  );
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const { stdout } = await execFileAsync(result.binaryPath, [], {
    encoding: "utf8",
    env: { ...process.env, SCRIPTC_DEFERRED_REPORT: "0" },
  });
  const lines = stdout.trimEnd().split("\n");
  expect(lines).toHaveLength(ATTEMPTS.length);
  const refusal = (what: string): RegExp =>
    new RegExp(
      `^Error 'module\\.stripTypeScriptTypes ${what}' is part of the standard library types ` +
        "but has no scriptc lowering yet \\[SC2020 at .*main\\.cjs:\\d+\\]$",
    );
  const expected = [
    refusal("with an option the object computes at run time"),
    refusal("with an option the object computes at run time"),
    refusal("with an option the object computes at run time"),
    refusal("with runtime-computed options"),
    refusal("in transform mode"),
  ];
  lines.forEach((line, i) => {
    const label = ATTEMPTS[i]?.[0] ?? "";
    expect(line.startsWith(`${label} `), line).toBe(true);
    expect(line.slice(label.length + 1)).toMatch(expected[i] as RegExp);
  });
});
