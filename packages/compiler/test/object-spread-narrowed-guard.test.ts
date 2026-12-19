// A `let` flag a closure assigns reads as its declared literal at the spread
// that tests it: `let cancelled = false` with a nested `set()` types
// `{ ...cancelled && { cancelled: true } }` as spreading nothing, so the members
// are absent from the literal's inferred shape. The flag decides at run time,
// and a falsy flag spreads nothing. The spread lowers as the conditional copy
// its syntax spells, and closure-assigned-spread-guard.cjs compares the result
// with Node. A TypeScript file keeps its own refusal (tsc reports the spread of
// the narrowed literal there, TS2698), and the pair outside a spread keeps
// SC1042 (logical-narrowed-binding.test.ts).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function compileSource(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-spread-narrowed-"));
  directories.push(dir);
  const entry = join(dir, "main.mjs");
  await writeFile(entry, source);
  return compile(entry, {
    entry,
    outDir: dir,
    outPath: join(dir, "program.ll"),
    outputKind: "llvm",
  });
}

test("a closure-assigned flag still guards an object spread", async () => {
  const result = await compileSource(`
function run(stop) {
  let cancelled = false;
  function set() { if (stop) cancelled = true; }
  set();
  return { start: 1, ...(cancelled && { cancelled: true }), ok: true };
}
console.log(JSON.stringify(run(false)), JSON.stringify(run(true)));
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});

test("a flag nothing assigns still folds its spread away", async () => {
  const result = await compileSource(`
function run() {
  let cancelled = false;
  return { start: 1, ...(cancelled && { cancelled: true }), ok: true };
}
console.log(JSON.stringify(run()));
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});
