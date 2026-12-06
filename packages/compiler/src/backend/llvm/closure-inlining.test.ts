import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import { emitLlvmModule } from "./emitter.js";

async function llvmFor(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-closure-inlining-"));
  try {
    const entry = join(dir, "main.ts"),
      output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(output, "utf8")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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

test("calls through captured bindings are charged to the inlining budget", async () => {
  // Each level calls the one below it through a captured binding, twice per level. The
  // emitted call reaches the lifted function directly after checking the closure's code
  // pointer, so the budget must count the site and double the expansion at each level;
  // otherwise every level would look cheap and a long chain could inline without bound.
  const lines = ["function chain(n: number): number {", "  const f0 = (): number => n;"];
  for (let i = 1; i <= 24; i++)
    lines.push(`  const f${i} = (): number => f${i - 1}() + f${i - 1}() + 1;`);
  lines.push("  return f24();", "}", "chain(1)");
  const ir = await llvmFor(lines.join("\n"));
  const marked =
    ir.match(/define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/g)?.length ?? 0;
  // The two cheapest bodies at the bottom fit the budget; charging each level twice its
  // callee's expansion keeps the rest out, so the chain cannot duplicate exponentially.
  expect(marked).toBeGreaterThanOrEqual(2);
  expect(marked).toBeLessThanOrEqual(4);
});

test("captured local copies of closures are charged to the inlining budget", async () => {
  // The same chain, but every level copies the closure below into a local that the next
  // closure captures and calls. The budget has to follow the copy to the closure it holds,
  // or the two calls per level stay out of the expansion graph.
  const lines = [
    "function chain(n: number): number {",
    "  const f0 = (): number => n;",
    "  const g0 = f0;",
  ];
  for (let i = 1; i <= 24; i++) {
    lines.push(`  const f${i} = (): number => g${i - 1}() + g${i - 1}() + 1;`);
    if (i < 24) lines.push(`  const g${i} = f${i};`);
  }
  lines.push("  return f24();", "}", "chain(1)");
  const ir = await llvmFor(lines.join("\n"));
  const marked =
    ir.match(/define internal \S+ @sc_\S+\(ptr %sc_env[^\n]*alwaysinline #0 \{/g)?.length ?? 0;
  expect(marked).toBeGreaterThanOrEqual(2);
  expect(marked).toBeLessThanOrEqual(4);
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
