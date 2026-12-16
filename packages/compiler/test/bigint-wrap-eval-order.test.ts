import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/** Emits LLVM for a program written to a temporary directory. */
async function emit(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-bigint-wrap-order-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), {
      pointerBits: 64,
      wasi: false,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The top-level initializer, where the corpus statements are emitted. */
function initBody(ll: string): string {
  const start = ll.indexOf("define internal void @sc_f__x25_init_0");
  expect(start).toBeGreaterThanOrEqual(0);
  const end = ll.indexOf("\ndefine ", start + 1);
  return ll.slice(start, end < 0 ? undefined : end);
}

/** The retained load of `global`, which is the only read of a bigint operand
 * the fused tree emits. */
function bigintRead(global: string): RegExp {
  return new RegExp(`load ptr, ptr @${global}\\n\\s+%\\w+ = call ptr @scr_bigint_retain_v\\(`);
}

/** A call to a fixed-width numeric function. */
function numberCall(callee: string): RegExp {
  return new RegExp(`call i32 @${callee}\\.i32\\(`);
}

/** Asserts `first` is emitted before `second` in the initializer. */
function expectBefore(ll: string, first: RegExp, second: RegExp): void {
  const body = initBody(ll);
  const before = body.search(first);
  const after = body.search(second);
  expect(before).toBeGreaterThanOrEqual(0);
  expect(after).toBeGreaterThanOrEqual(0);
  expect(before).toBeLessThan(after);
}

/** Asserts the BigInt(number) call is emitted before the tree's read of the
 * variable it writes. */
function expectCallBeforeRead(ll: string, callee: string, global: string): void {
  expectBefore(ll, numberCall(callee), bigintRead(global));
}

test("BigInt(number) operands run before a later read of the variable they write", async () => {
  const exact = await emit(`let target = 1n;
function bump(): number {
  target = 100n;
  return 5;
}
const sum = BigInt(bump()) + target;
console.log(sum.toString());
`);
  expectCallBeforeRead(exact, "sc_f_bump", "sc_g_e_target");

  const fixedWidth = await emit(`let target = 1n;
function bump(): number {
  target = 50n;
  return 3;
}
const sum = BigInt.asUintN(64, BigInt(bump()) + target);
console.log(sum.toString());
`);
  expect(fixedWidth).toContain("bigint.wrap.fast");
  expectCallBeforeRead(fixedWidth, "sc_f_bump", "sc_g_e_target");

  const masked = await emit(`let target = 1n;
function bump(): number {
  target = 7n;
  return 4;
}
const sum = (BigInt(bump()) + target) & 0xffn;
console.log(sum.toString());
`);
  expect(masked).toContain("bigint.wrap.fast");
  expectCallBeforeRead(masked, "sc_f_bump", "sc_g_e_target");
});

test("one fused tree keeps two BigInt(number) operands in source order", async () => {
  const mixed = await emit(`let q = 1n;
let k = 2;
function step(n: number): number {
  q = q + BigInt(n);
  k = k + 1;
  return n;
}
const total = BigInt(step(2)) + q * BigInt(k);
console.log(total.toString());
`);
  // The whole expression is the tree: one leaf read of `q`, two number
  // operands, and no plain addition around it.
  expect(mixed).toContain("[1 x ptr]");
  expect(mixed).toContain("[2 x double]");
  expect(mixed).toContain("bigint.wrap.slow");
  expect(mixed).not.toContain("@scr_bigint_add(");
  expectBefore(mixed, numberCall("sc_f_step"), bigintRead("sc_g_e_q"));
  expectBefore(mixed, numberCall("sc_f_step"), /load double, ptr @sc_g_e_k/);
});

test("the exact fallback keeps BigInt(number) calls before the wide read", async () => {
  const wide = await emit(`let target = 1n;
function widen(): number {
  target = (1n << 100n) + 3n;
  return 2;
}
const sum = BigInt(widen()) + target;
console.log(sum.toString());
`);
  // A wide leaf sends the tree to the exact evaluator at run time, so both
  // paths stay in one tree and the call still precedes the read.
  expect(wide).toContain("bigint.wrap.fast");
  expect(wide).toContain("bigint.wrap.slow");
  expect(wide).toContain("@scr_bigint_wrap_eval");
  expectCallBeforeRead(wide, "sc_f_widen", "sc_g_e_target");
});
