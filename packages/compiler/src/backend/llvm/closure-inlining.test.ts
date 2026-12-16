import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";
import { emitLlvmModule } from "./emitter.js";
import { closureInlineHint } from "./emit-function.js";

async function moduleFor(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-closure-inlining-"));
  try {
    const entry = join(dir, "main.ts"),
      output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return deserializeModule(await readFile(output, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function llvmFor(source: string): Promise<string> {
  return emitLlvmModule(await moduleFor(source));
}

/** The lifted function a module-level binding (e.g. `%g.e.f8`) is assigned. */
function closureName(mod: IrModule, globalId: string): string {
  let found: string | undefined;
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        if (stmt.kind === "assign" && stmt.localId === globalId && stmt.value.kind === "closure")
          found = stmt.value.fnName;
        return true;
      },
      expr: () => true,
    });
  if (found === undefined) throw new Error(`no closure is assigned to ${globalId}`);
  return found;
}

/** Whether the definition of `name` carries the alwaysinline hint. */
function hinted(ir: string, name: string): boolean {
  const definition = ir.split("\n").find((line) => line.includes(`{ ; ${name}`));
  if (definition === undefined) throw new Error(`no definition for ${name}`);
  return definition.includes("alwaysinline");
}

/** A chain of module-level arrow closures, each calling the previous twice. */
function closureChain(depth: number): string {
  return [
    "const f0 = (x: number) => x + 1;",
    ...Array.from(
      { length: depth },
      (_, i) => `const f${i + 1} = (x: number) => f${i}(x) + f${i}(x);`,
    ),
    `console.log(f${depth}(1));`,
  ].join("\n");
}

test("a small lifted closure body is marked alwaysinline", async () => {
  const ir = await llvmFor(`
function make() {
  let n = 0
  function inc() {
    n = n + 1
  }
  inc()
  return inc
}
make()()
`);
  expect(ir).toMatch(/define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/);
});

test("a profile-guided build leaves a small closure's inline to the profile", async () => {
  const source = `
function make() {
  let n = 0
  function inc() {
    n = n + 1
  }
  inc()
  return inc
}
make()()
`;
  const mod = await moduleFor(source);
  expect(emitLlvmModule(mod)).toMatch(
    /define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/,
  );
  // A small body keeps the forced inline even under a profile: the call is
  // cheap, and its indirect call sites would not be profile-attributed.
  const guided = emitLlvmModule(mod, { profileGuided: true });
  expect(guided).toMatch(/define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/);
});

test("the profile-guided hint leaves larger bodies to the profile", () => {
  expect(closureInlineHint(true, 64)).toBe(true);
  expect(closureInlineHint(true, 200)).toBe(true);
  expect(closureInlineHint(true, undefined)).toBe(true);
  expect(closureInlineHint(true, 63)).toBe(false);
  expect(closureInlineHint(false, 10_000)).toBe(false);
});

test("a lifted closure body above the inline size keeps the cost model's decision", async () => {
  const body = Array.from({ length: 140 }, () => "    n = n + 1").join("\n");
  const ir = await llvmFor(`
function make() {
  let n = 0
  function big() {
${body}
  }
  return big
}
make()()
`);
  expect(ir).not.toMatch(/define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/);
});

test("a small closure calling another closure still gets the hint", async () => {
  const mod = await moduleFor(`
const base = (x: number) => x + 1;
const wrap = (x: number) => base(x) + 1;
console.log(wrap(1));
`);
  const ir = emitLlvmModule(mod);
  expect(hinted(ir, closureName(mod, "%g.e.base"))).toBe(true);
  expect(hinted(ir, closureName(mod, "%g.e.wrap"))).toBe(true);
});

test("a closure chain past the transitive budget drops the hint", async () => {
  const mod = await moduleFor(closureChain(8));
  const ir = emitLlvmModule(mod);
  // The leaf is small and stays hinted; the deepest layers call their
  // predecessor twice, so their inlined expansion is 2^depth nodes.
  expect(hinted(ir, closureName(mod, "%g.e.f0"))).toBe(true);
  expect(hinted(ir, closureName(mod, "%g.e.f8"))).toBe(false);
  // Past the budget the hints stop instead of accumulating one per layer.
  const hints = (ir.match(/ alwaysinline #0 \{/g) ?? []).length;
  expect(hints).toBeLessThan(9);
});

test("the hinted set does not grow with the chain's depth", async () => {
  const counted = async (depth: number): Promise<number> => {
    const ir = await llvmFor(closureChain(depth));
    return (ir.match(/ alwaysinline #0 \{/g) ?? []).length;
  };
  expect(await counted(12)).toBe(await counted(4));
});

test("a recursive closure is never marked alwaysinline", async () => {
  const mod = await moduleFor(`
const fact = (x: number): number => (x <= 1 ? 1 : x * fact(x - 1));
console.log(fact(5));
`);
  const ir = emitLlvmModule(mod);
  expect(hinted(ir, closureName(mod, "%g.e.fact"))).toBe(false);
});

/** Whether the definition whose comment names `part` (e.g. `_bump`) carries
 * the alwaysinline hint. */
function hintedByPart(ir: string, part: string): boolean {
  const definition = ir
    .split("\n")
    .find((line) => line.startsWith("define ") && line.includes(part));
  if (definition === undefined) throw new Error(`no definition for ${part}`);
  return definition.includes("alwaysinline");
}

test("a small closure called from a small caller keeps the forced inline", async () => {
  const ir = await llvmFor(`
function make() {
  let n = 0
  function bump() {
    n = n + 1
  }
  function once() {
    bump()
  }
  once()
  return once
}
make()()
`);
  expect(hintedByPart(ir, "_bump")).toBe(true);
});

test("a caller that would copy a closure dozens of times drops the forced inline", async () => {
  // setThumb's shape: one function calls a tiny helper 15 times, so the
  // per-body budget passes while the caller would grow by the sum.
  const calls = Array.from({ length: 40 }, () => "    bump()").join("\n");
  const ir = await llvmFor(`
function make() {
  let n = 0
  function bump() {
    n = n + 1
  }
  function many() {
${calls}
  }
  many()
  return many
}
make()()
`);
  expect(hintedByPart(ir, "_bump")).toBe(false);
});
