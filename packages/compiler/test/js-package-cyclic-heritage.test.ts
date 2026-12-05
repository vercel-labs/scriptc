import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile } from "../src/index.js";

/* A dependency's unchecked JavaScript can declare cyclic heritage chains in
 * code the program never runs (`class A extends A {}`, or a two-class cycle).
 * The method census follows a class's extends chain when a callable property
 * write matches a method name; without a visited guard that walk follows the
 * cycle forever and the compile never finishes — a compile-time denial of
 * service from a dependency whose checker diagnostics are excluded. */
const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/js-package-cyclic-heritage");

function project(): { entry: string } {
  const root = join(dir, "case");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules/cyclicpkg"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "case", private: true, type: "commonjs" }),
  );
  writeFileSync(
    join(root, "node_modules/cyclicpkg/package.json"),
    JSON.stringify({ name: "cyclicpkg", version: "1.0.0", main: "index.js" }),
  );
  writeFileSync(
    join(root, "node_modules/cyclicpkg/index.js"),
    `function neverCalled() {\n  class Cyc1 extends Cyc2 {}\n  class Cyc2 extends Cyc1 {}\n  class Self extends Self {}\n}\nclass Base {\n  m() { console.log("base"); }\n}\nexports.Base = Base;\nexports.neverCalled = neverCalled;\n`,
  );
  const entry = join(root, "main.js");
  writeFileSync(
    entry,
    `const { Base, neverCalled } = require("cyclicpkg");\nclass Local { m() { console.log("local"); } }\nconst obj = { m: () => {} };\nobj.m = () => console.log("own");\nconsole.log(typeof neverCalled, "done", new Base() instanceof Base, typeof new Local().m, obj.m.name.length > 0);\n`,
  );
  return { entry };
}

test("a dependency's cyclic heritage chains do not hang the method census", async () => {
  const { entry } = project();
  // The walk this covers is exponential-time at best and never-ending on a
  // cycle; bound the analysis so a regression fails here instead of hanging.
  const start = performance.now();
  const analysis = analyze(entry, { npmStatic: ["cyclicpkg"] });
  const elapsed = performance.now() - start;
  expect(analysis.coverage.preflightFailed, JSON.stringify(analysis.coverage.diagnostics)).toBe(
    false,
  );
  expect(analysis.coverage.diagnostics).toEqual([]);
  // The three cyclic heritage clauses defer to run time (they throw where they
  // run, and the never-called function never runs them); everything else
  // compiles statically.
  expect(analysis.coverage.stats.statementsFailed).toBe(3);
  expect(elapsed).toBeLessThan(60_000);

  const result = await compile(entry, {
    outDir: join(dir, "out"),
    outPath: join(dir, "out/main"),
    backend: "llvm",
    optimization: "dev",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    npmStatic: ["cyclicpkg"],
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  const native = execFileSync(result.binaryPath, { encoding: "utf8", timeout: 120_000 });
  const oracle = execFileSync(process.execPath, [entry], { encoding: "utf8", timeout: 120_000 });
  // Node runs the same program: the cyclic classes are never evaluated, and
  // the rest behaves as it does under Node.
  expect(native).toBe(oracle);
  expect(native).toBe("function done true function false\n");
}, 600_000);
