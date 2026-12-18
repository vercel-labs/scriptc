// performance.measure.bind(thisArg, ...): the receiver of `measure` is
// evaluated first, as Node does. Only a binding read as that receiver lowers;
// a call or member read can run code or throw, and the helper runs the
// intrinsic measure without it, so that form is refused.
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
  const dir = await mkdtemp(join(tmpdir(), "scriptc-perf-bind-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(entry, source);
  return compile(entry, {
    entry,
    outDir: dir,
    outPath: join(dir, "program.ll"),
    outputKind: "llvm",
  });
}

test("a member receiver of measure is not lowered", async () => {
  const result = await compileSource(`
import * as perf_hooks from "node:perf_hooks";
const bound = perf_hooks.performance.measure.bind(perf_hooks.performance, "x", {
  start: 0,
  end: 1,
});
console.log(typeof bound);
`);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC2020");
});

test("a call returning the perf_hooks namespace as the receiver is not lowered", async () => {
  const result = await compileSource(`
import * as perf_hooks from "node:perf_hooks";
function getPerf(): typeof import("node:perf_hooks") {
  console.log("getPerf ran");
  return perf_hooks;
}
const bound = getPerf().performance.measure.bind(performance, "x", {
  start: 0,
  end: 1,
});
console.log(typeof bound);
`);
  // The call's side effects and value are not evaluated away by the lowering.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC2020");
});

test("an imported performance binding as the receiver lowers", async () => {
  const result = await compileSource(`
import { performance as perf } from "node:perf_hooks";
const bound = perf.measure.bind(perf, "x", { start: 0, end: 1 });
console.log(typeof bound);
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});

test("a member this-argument with a binding receiver is still evaluated and lowered", async () => {
  const result = await compileSource(`
import * as perf_hooks from "node:perf_hooks";
const bound = performance.measure.bind(perf_hooks.performance, "x", {
  start: 0,
  end: 1,
});
console.log(typeof bound);
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});
