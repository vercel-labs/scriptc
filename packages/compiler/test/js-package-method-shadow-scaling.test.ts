import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile } from "../src/index.js";

/* A dependency with a large cyclic heritage and many method names, every one
 * written through an unrelated object. The method census answers each write
 * from a class's ancestry; computing the ancestry per class and per queried
 * name costs the product of the class count and the name count, so this
 * linear-size program drove quadratic work (41 s at 400 x 400 on the live
 * head). The ancestry is now computed once per class. */
const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/js-package-method-shadow-scaling");

const CLASSES = 400;
const METHODS = 400;

function project(): string {
  const root = join(dir, "case");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules/bigcyc"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "case", private: true, type: "commonjs" }),
  );
  writeFileSync(
    join(root, "node_modules/bigcyc/package.json"),
    JSON.stringify({ name: "bigcyc", version: "1.0.0", main: "index.js" }),
  );
  const library = ["function neverCalled() {"];
  for (let index = 0; index < CLASSES; index++)
    library.push(`  class C${index} extends C${(index + 1) % CLASSES} {}`);
  library.push("}", "class Base {");
  for (let index = 0; index < METHODS; index++) library.push(`  m${index}() {}`);
  library.push("}", "exports.Base = Base;", "exports.neverCalled = neverCalled;");
  writeFileSync(join(root, "node_modules/bigcyc/index.js"), library.join("\n") + "\n");
  const entry = join(root, "main.js");
  const main = ['const { Base, neverCalled } = require("bigcyc");', "const obj = {"];
  for (let index = 0; index < METHODS; index++) main.push(`  m${index}: () => {},`);
  main.push("};");
  for (let index = 0; index < METHODS; index++)
    main.push(`obj.m${index} = () => console.log(${index});`);
  main.push("console.log(typeof neverCalled, new Base() instanceof Base);");
  writeFileSync(entry, main.join("\n") + "\n");
  return entry;
}

test("a large cyclic hierarchy with many method writes compiles in bounded time", async () => {
  const entry = project();
  const start = performance.now();
  const analysis = analyze(entry, { npmStatic: ["bigcyc"] });
  const elapsed = performance.now() - start;
  expect(analysis.coverage.preflightFailed, JSON.stringify(analysis.coverage.diagnostics)).toBe(
    false,
  );
  expect(analysis.coverage.diagnostics).toEqual([]);
  // The per-class-and-name ancestry walk took ~41 s for this program on the
  // live head; one ancestry per class takes a few seconds.
  expect(elapsed).toBeLessThan(20_000);

  const result = await compile(entry, {
    outDir: join(dir, "out"),
    outPath: join(dir, "out/main"),
    backend: "llvm",
    optimization: "dev",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    npmStatic: ["bigcyc"],
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  const native = execFileSync(result.binaryPath, { encoding: "utf8", timeout: 120_000 });
  const oracle = execFileSync(process.execPath, [entry], { encoding: "utf8", timeout: 120_000 });
  expect(native).toBe(oracle);
  expect(native).toBe("function true\n");
}, 600_000);
