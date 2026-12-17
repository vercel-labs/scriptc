import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile } from "../src/index.js";

/* Many shallow siblings of one base, each declaring a distinct method, and one
 * callable write per name on an unrelated object. The census answers each
 * write from a class's ancestry; filling that ancestry must never write a
 * descendant's names onto a cached ancestor: with N siblings sharing a base,
 * every sibling added its own name to the base's cached set (and copied the
 * growing set), so time and memory grew with the square of N. */
const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/js-package-method-shadow-siblings");

const SIBLINGS = 600;

function project(): string {
  const root = join(dir, "case");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules/sib"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "case", private: true, type: "commonjs" }),
  );
  writeFileSync(
    join(root, "node_modules/sib/package.json"),
    JSON.stringify({ name: "sib", version: "1.0.0", main: "index.js" }),
  );
  const library = ["class Base {}"];
  for (let index = 0; index < SIBLINGS; index++)
    library.push(`class S${index} extends Base { m${index}() {} }`);
  library.push("exports.Base = Base;");
  writeFileSync(join(root, "node_modules/sib/index.js"), library.join("\n") + "\n");
  const entry = join(root, "main.js");
  const main = ['const { Base } = require("sib");', "const obj = {"];
  for (let index = 0; index < SIBLINGS; index++) main.push(`  m${index}: () => {},`);
  main.push("};");
  for (let index = 0; index < SIBLINGS; index++)
    main.push(`obj.m${index} = () => console.log(${index});`);
  main.push("console.log(new Base() instanceof Base);");
  writeFileSync(entry, main.join("\n") + "\n");
  return entry;
}

test("many sibling classes keep the ancestry cache's work linear", async () => {
  const entry = project();
  const start = performance.now();
  const analysis = analyze(entry, { npmStatic: ["sib"] });
  const elapsed = performance.now() - start;
  expect(analysis.coverage.preflightFailed, JSON.stringify(analysis.coverage.diagnostics)).toBe(
    false,
  );
  expect(analysis.coverage.diagnostics).toEqual([]);
  expect(elapsed).toBeLessThan(60_000);

  const result = await compile(entry, {
    outDir: join(dir, "out"),
    outPath: join(dir, "out/main"),
    backend: "llvm",
    optimization: "dev",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    npmStatic: ["sib"],
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  const native = execFileSync(result.binaryPath, { encoding: "utf8", timeout: 120_000 });
  const oracle = execFileSync(process.execPath, [entry], { encoding: "utf8", timeout: 120_000 });
  expect(native).toBe(oracle);
  expect(native).toBe("true\n");
}, 600_000);
