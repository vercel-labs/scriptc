/* `process.getBuiltinModule` answers whichever module its id names at run
 * time, and its table carries each module's member values, some of which a
 * target cannot host. The table is a speculative reflection edge
 * (IrFunction.speculativeDispatch) while only a table holds it: a JavaScript
 * module that keeps the global object, as effect's modules do, reaches
 * something like `os.freemem` nowhere, so a target that cannot host it keeps
 * that member as a runtime refusal instead of refusing the program (issue
 * #5649, where a program importing `effect/Effect` was refused with SC3002
 * citing system memory statistics it never reads).
 *
 * A program that names the loader, or that stores the process object as a
 * value, keeps every unhostable member's build-time diagnostic: those sites
 * hand the loader a module id the compiler does not resolve. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import {
  fenceSpeculativeWasiFunctions,
  moduleWasiUnavailableSurface,
} from "../src/backend/target-diagnostics.js";
import type { IrFunction, IrModule } from "../src/ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** The lowered program of `source`, written as `main.js`: the IR a
 * wasm32-wasi build hands the target's gate before it decides. */
async function lowerProgram(source: string, file = "main.js"): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-builtin-values-")));
  dirs.push(dir);
  const entry = join(dir, file);
  await writeFile(entry, source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

function named(mod: IrModule, name: string): IrFunction {
  const fn = mod.functions.find((candidate) => candidate.name === name);
  if (fn === undefined) throw new Error(`the program has no ${name}`);
  return fn;
}

test("holding a global object keeps its module table a speculative edge", async () => {
  const mod = await lowerProgram(
    `const held = globalThis.process;
if (typeof held === "object" && held !== null) console.log(typeof held.cwd);
`,
  );
  expect(named(mod, "%builtin.process.getBuiltinModule").speculativeDispatch).toBe(true);
  // Before the fence the scan finds the member in the loader's os table,
  // which is the refusal every wasm32-wasi build of such a program used to
  // report; the fence turns that member, and no other, into a runtime
  // refusal.
  expect(moduleWasiUnavailableSurface(mod)?.surface).toContain("system memory statistics");
  fenceSpeculativeWasiFunctions(mod);
  expect(moduleWasiUnavailableSurface(mod)).toBeNull();
  const freemem = mod.functions.find((fn) => fn.name.startsWith("%builtin.value.os.freemem."));
  expect(freemem?.body).toMatchObject([
    {
      kind: "runtimeFence",
      code: "SC3002",
      message: expect.stringContaining("system memory statistics"),
    },
  ]);
});

test("an unrelated name does not count as a held object", async () => {
  // The alias is spelled `process`, so a property of the same spelling and a
  // shadowing parameter resolve to other symbols: neither holds the object
  // or samples the loader, and the table stays speculative.
  const mod = await lowerProgram(
    `const process = globalThis.process;
const metadata = { process: "unrelated" };
function describe(process) {
  return process;
}
if (typeof process === "object" && process !== null)
  console.log(typeof process.cwd, metadata.process, describe("shadowed"));
`,
  );
  expect(named(mod, "%builtin.process.getBuiltinModule").speculativeDispatch).toBe(true);
  expect(moduleWasiUnavailableSurface(mod)?.surface).toContain("system memory statistics");
  fenceSpeculativeWasiFunctions(mod);
  expect(moduleWasiUnavailableSurface(mod)).toBeNull();
});

test.each([
  [
    "a module id taken from a stored object",
    `function load(host, key) {
  return host[key]("node:os").freemem() > 0;
}
console.log(load(globalThis.process, "getBuiltinModule"));
`,
  ],
  [
    "the spelled loader",
    `const load = process.getBuiltinModule;
console.log(load("node:os").freemem() > 0);
`,
  ],
])("naming the loader keeps its build refusal: %s", async (_name, source) => {
  const mod = await lowerProgram(source);
  expect(named(mod, "%builtin.process.getBuiltinModule").speculativeDispatch).toBeUndefined();
  fenceSpeculativeWasiFunctions(mod);
  expect(moduleWasiUnavailableSurface(mod)?.surface).toContain("system memory statistics");
});

test.each([
  [
    "through a binding under a literal key",
    `const held = globalThis.process;
if (typeof held === "object" && held !== null) console.log(held["getBuiltinModule"]("node:os").freemem());
`,
  ],
  [
    "through a binding under a key the compiler cannot resolve",
    `const held = globalThis.process;
const key = "getBuiltinModule";
if (typeof held === "object" && held !== null) console.log(held[key]("node:os").freemem());
`,
  ],
  [
    "through a binding that goes to another function",
    `function load(host) {
  return host["getBuiltinModule"]("node:os").freemem();
}
const held = globalThis.process;
console.log(load(held));
`,
  ],
])("indexing a held object keeps the loader's build refusal: %s", async (_name, source) => {
  const mod = await lowerProgram(source);
  expect(named(mod, "%builtin.process.getBuiltinModule").speculativeDispatch).toBeUndefined();
  fenceSpeculativeWasiFunctions(mod);
  expect(moduleWasiUnavailableSurface(mod)?.surface).toContain("system memory statistics");
});

// A destructured loader is a JavaScript value read of a Node value native
// code has no value for, so it is refused where it is read (SC2020) and the
// module table is not carried at all: another spelling of the same read
// cannot reach os.freemem through it.
test("a destructured loader carries no module table", async () => {
  const mod = await lowerProgram(
    `const { getBuiltinModule } = globalThis.process;
console.log(typeof getBuiltinModule);
`,
  );
  expect(mod.functions.some((fn) => fn.name === "%builtin.process.getBuiltinModule")).toBe(false);
});

test("a program that spells the memory statistic keeps its build refusal", async () => {
  const mod = await lowerProgram(
    `import { freemem } from "node:os";
console.log(freemem() > 0);
`,
    "main.mjs",
  );
  fenceSpeculativeWasiFunctions(mod);
  expect(moduleWasiUnavailableSurface(mod)?.surface).toContain("system memory statistics");
});
