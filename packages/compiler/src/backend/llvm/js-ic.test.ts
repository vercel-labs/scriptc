import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import { emitLlvmModule } from "./emitter.js";
import { JS_BITS } from "./jsval-encoding.js";

/** Compile `source` and emit its LLVM module for a 64-bit target. */
async function llvmFor(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-js-ic-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), {
      pointerBits: 64,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a dynamic property store keeps a primitive immediate on the inline path", async () => {
  const ir = await llvmFor(`
function fill(target: any): void {
  target.flag = false;
  target.yes = true;
}
const value: any = {};
fill(value);
`);
  // The stored words are the false and true immediates.
  expect(ir).toContain(`select i1 false, i64 ${JS_BITS.true}, i64 ${JS_BITS.false}`);
  // slotStore writes every word below the cell tag (doubles, undefined,
  // null, false, true) directly and reaches the runtime only for heap words.
  const guard = (threshold: string) =>
    new RegExp(
      `icmp ult i64 %\\w+, ${threshold}\\n {2}br i1 %\\w+, label %sst\\.w\\d+, label %sst\\.h\\d+`,
    );
  expect(ir).toMatch(guard(JS_BITS.cellTag));
  expect(ir).not.toMatch(guard(JS_BITS.limit));
});
