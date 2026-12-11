import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/** The runtime's ToNumber: it throws Node's TypeError for a BigInt, where
 * Number() converts it. The dynamic representation decides which tier's
 * coercion call the module carries. */
const TO_NUMBER = new Set(["dyn.toNumberCoerce", "js.toNumberCoerce"]);

/** libCall names of one entry file's lowered module, with their counts. */
async function libCalls(source: string): Promise<Map<string, number>> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-class-unary-plus-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const ir = JSON.parse(await readFile(outPath, "utf8")) as unknown;
    const calls = new Map<string, number>();
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      const node = value as Record<string, unknown>;
      if (node["kind"] === "libCall") {
        const fn = String(node["fn"]);
        calls.set(fn, (calls.get(fn) ?? 0) + 1);
      }
      for (const key of Object.keys(node)) walk(node[key]);
    };
    walk(ir);
    return calls;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function toNumberCalls(calls: Map<string, number>): number {
  return [...calls].filter(([fn]) => TO_NUMBER.has(fn)).reduce((sum, [, count]) => sum + count, 0);
}

test("unary plus of a class whose valueOf answers a BigInt lowers to ToNumber", async () => {
  // Node throws `TypeError: Cannot convert a BigInt value to a number` for
  // `+new B()`; the checked-dynamic ToNumber raises exactly that, where the
  // number constructor Number() uses would convert the BigInt to 123.
  const calls = await libCalls(`class B {
  valueOf(): bigint {
    return 123n;
  }
}
const plus = +new B();
console.log(plus);
`);
  expect(toNumberCalls(calls)).toBe(1);
  expect(calls.has("dyn.numberConstructor")).toBe(false);
});

test("Number() of the same class still converts the BigInt", async () => {
  const calls = await libCalls(`class B {
  valueOf(): bigint {
    return 123n;
  }
}
console.log(Number(new B()));
`);
  expect(calls.get("bigint.toF64")).toBe(1);
  expect(toNumberCalls(calls)).toBe(0);
  expect(calls.has("dyn.numberConstructor")).toBe(false);
});

test("unary plus of a class whose conversion answers a primitive union lowers to ToNumber", async () => {
  const calls = await libCalls(`class B {
  value: bigint | string;
  constructor(value: bigint | string) {
    this.value = value;
  }
  valueOf(): bigint | string {
    return this.value;
  }
}
try {
  console.log(+new B(123n));
} catch (error) {
  console.log((error as Error).message);
}
`);
  expect(toNumberCalls(calls)).toBe(1);
  expect(calls.has("dyn.numberConstructor")).toBe(false);
});

test("unary plus of a class whose toString answers a string keeps StringToNumber", async () => {
  const calls = await libCalls(`class S {
  toString(): string {
    return "12";
  }
}
console.log(+new S());
`);
  expect(calls.get("num.fromString")).toBe(1);
  expect(toNumberCalls(calls)).toBe(0);
});
