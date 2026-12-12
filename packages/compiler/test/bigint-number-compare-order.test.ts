import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/** Emits LLVM for a program written to a temporary directory. */
async function emit(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-bigint-number-compare-"));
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

/** Asserts `first` is emitted before `second` in the initializer. */
function expectBefore(ll: string, first: RegExp, second: RegExp): void {
  const body = initBody(ll);
  const before = body.search(first);
  const after = body.search(second);
  expect(before, `${first} is emitted`).toBeGreaterThanOrEqual(0);
  expect(after, `${second} is emitted`).toBeGreaterThanOrEqual(0);
  expect(before, `${first} is emitted before ${second}`).toBeLessThan(after);
}

// `bigint.cmpNumber` takes the bigint operand first, so a number left operand
// whose evaluation this comparison could reorder is read before the bigint
// operand runs.
test("a number operand the bigint side may write is read first", async () => {
  const ll = await emit(`let held = 1;
function setHeld(): bigint {
  held = 100;
  return 5n;
}
console.log(held < setHeld(), held);
`);
  expectBefore(ll, /load double, ptr @sc_g_e_held/, /call ptr @sc_f_setHeld\(\)/);
});

test("a number field the bigint side may write is read first", async () => {
  const ll = await emit(`const box = { n: 2 };
function setField(): bigint {
  box.n = 900;
  return 5n;
}
console.log(box.n < setField(), box.n);
`);
  expectBefore(ll, /load double, ptr %t\d+/, /call ptr @sc_f_setField\(\)/);
});

test("a number operand that is a call runs before the bigint operand", async () => {
  const ll = await emit(`function read(): number {
  return 3;
}
function limit(): bigint {
  return 5n;
}
console.log(read() < limit());
`);
  expectBefore(ll, /call i32 @sc_f_read\.i32\(\)/, /call ptr @sc_f_limit\(\)/);
});

// A pair that repeats for free keeps the direct comparison: no hidden local
// is materialized for it.
test("a pure pair emits no hidden number local", async () => {
  const ll = await emit(`const count = 4;
const limit = 5n;
console.log(count < limit, count >= limit);
`);
  const body = initBody(ll);
  expect(body).not.toMatch(/bignum/);
  expect(body.match(/@scr_bigint_cmp_number\(/g)?.length).toBe(2);
});
