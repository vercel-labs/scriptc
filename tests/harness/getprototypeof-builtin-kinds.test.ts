// Object.getPrototypeOf answers Node's prototype for plain objects, arrays,
// functions and program class instances. For the built-in classes whose
// prototype object this runtime does not model, the edge keeps the named
// SC2020 refusal instead of answering a plain object Node's chain disagrees
// with.
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

const KINDS = [
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "RegExp",
  "Date",
  "ArrayBuffer",
  "DataView",
  "Uint8Array",
  "Int32Array",
  "Float64Array",
  "URL",
  "Blob",
  "EventTarget",
  "AbortController",
  "Generator",
] as const;

const EXPRESSIONS: Record<(typeof KINDS)[number], string> = {
  Map: "new Map()",
  Set: "new Set()",
  WeakMap: "new WeakMap()",
  WeakSet: "new WeakSet()",
  Promise: "Promise.resolve(1)",
  RegExp: "/x/",
  Date: "new Date(0)",
  ArrayBuffer: "new ArrayBuffer(8)",
  DataView: "new DataView(new ArrayBuffer(8))",
  Uint8Array: "new Uint8Array(2)",
  Int32Array: "new Int32Array(2)",
  Float64Array: "new Float64Array(2)",
  URL: 'new URL("http://x/")',
  Blob: "new Blob([])",
  EventTarget: "new EventTarget()",
  AbortController: "new AbortController()",
  Generator: "(function* () { yield 1; })()",
};

test("Object.getPrototypeOf refuses the unmodeled built-in kinds by name", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-getprototypeof-kinds-"));
  const entry = join(outDir, "main.ts");
  const attempts = KINDS.map(
    (kind) => `try {
  Object.getPrototypeOf(${EXPRESSIONS[kind]});
  console.log("${kind}", "answered");
} catch (error) {
  const refused = error as { name: string; code?: string; message: string };
  console.log(
    "${kind}",
    refused.name,
    refused.code,
    refused.message.startsWith("Object.getPrototypeOf on this value is not supported yet"),
  );
}`,
  ).join("\n");
  writeFileSync(entry, `${attempts}\n`);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  expect(stdout).toBe(KINDS.map((kind) => `${kind} Error SC2020 true`).join("\n") + "\n");
  expect(stderr).toBe("");
});
