/* Accessor property writes on typed classes stay in the static tier under
 * --strict: a plain assignment, compound assignment, ++/--, the bracket
 * spelling, an inherited accessor and a static accessor all call the
 * getter/setter directly, with no SC61xx hint and no dynamic statement.
 * The strict build also runs and matches Node. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { analyze, compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixture = join(repoRoot, "tests/coverage-fixtures/strict-class-accessor-writes.ts");
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(
  repoRoot,
  "node_modules/.cache/scriptc-tests/strict-class-accessor-writes",
  flavor,
);

test("typed class accessor writes take no SC61xx under --strict", () => {
  const { coverage } = analyze(fixture, { strict: true });
  expect(coverage.strictDynamic).toBeUndefined();
  expect(coverage.diagnostics.map((d) => d.code).filter((code) => code.startsWith("SC61"))).toEqual(
    [],
  );
  expect(coverage.stats.statementsDynamic).toBe(0);
});

test("a --strict build of typed class accessor writes runs as Node does", async () => {
  mkdirSync(outDir, { recursive: true });
  const result = await compile(fixture, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    strict: true,
  });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  const [native, node] = await Promise.all([
    execFileAsync(result.binaryPath, [], { encoding: "utf8" }),
    execFileAsync(process.execPath, [fixture], { encoding: "utf8" }),
  ]);
  expect(native.stdout).toBe(node.stdout);
});
