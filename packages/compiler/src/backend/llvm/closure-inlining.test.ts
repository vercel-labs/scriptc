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
