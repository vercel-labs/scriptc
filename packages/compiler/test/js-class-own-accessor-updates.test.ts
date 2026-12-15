import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

async function lower(name: string, source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-own-accessor-"));
  try {
    const entry = join(dir, name),
      output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    return module;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const text = (module: IrModule): string => JSON.stringify(module);

/** The class every scenario writes through: an accessor pair a program can
 * shadow on one instance. */
const COUNTER = `
class Counter {
  constructor() {
    this.n = 0;
  }
  get count() {
    return this.n;
  }
  set count(value) {
    this.n = value;
  }
}
`;

/** The own write of an accessor-typed member: the descriptor read, then the
 * `dyn.bagSet` that answers any own property the descriptor found. */
function expectOwnDescriptorWrite(ir: string): void {
  expect(ir).toContain('"fn":"dyn.getOwnPropertyDescriptor"');
  expect(ir).toContain('"fn":"dyn.bagSet"');
}

/** Node evaluates the receiver, then the right-hand side, and only then runs
 * [[Set]]: the stored value is computed before the bag the write consults is
 * read, so a right-hand side that defines the own property changes what the
 * write sees. */
function expectReceiverThenValueThenBag(ir: string): void {
  const declared = (local: string): number => ir.indexOf(`{"kind":"varDecl","localId":"${local}`);
  const receiver = declared("%ownAccessorReceiver");
  const value = declared("%ownAccessorValue");
  const bag = declared("%ownAccessorBag");
  expect(receiver).toBeGreaterThanOrEqual(0);
  expect(value).toBeGreaterThan(receiver);
  expect(bag).toBeGreaterThan(value);
}

test("a computed increment on a JavaScript class instance consults its own accessor", async () => {
  const module = await lower(
    "main.js",
    `${COUNTER}
const counter = new Counter();
Object.defineProperty(counter, "count", {
  get() {
    return 100;
  },
  set(value) {
    this.own = value;
  },
  configurable: true,
});
counter["count"]++;
console.log(counter.n, counter.own);
`,
  );
  expectOwnDescriptorWrite(text(module));
});

test("sloppy code ignores a write an own getter-only accessor refuses", async () => {
  const module = await lower(
    "main.js",
    `${COUNTER}
const counter = new Counter();
Object.defineProperty(counter, "count", { get() { return 100; }, configurable: true });
counter["count"] = 5;
console.log(counter.count);
`,
  );
  const ir = text(module);
  expectOwnDescriptorWrite(ir);
  // The own descriptor answers the write whether or not it carries a setter:
  // sloppy code reaches the runtime write only when the property can take it.
  expect(ir).toContain('"then":[{"kind":"if","cond":{"kind":"logical","op":"||"');
});

test("sloppy code ignores a write an own non-writable data property refuses", async () => {
  const module = await lower(
    "main.js",
    `${COUNTER}
const counter = new Counter();
Object.defineProperty(counter, "count", { value: 50, writable: false, configurable: true });
counter["count"] = 5;
console.log(counter.count);
`,
  );
  const ir = text(module);
  expectOwnDescriptorWrite(ir);
  expect(ir).toContain('"then":[{"kind":"if","cond":{"kind":"logical","op":"||"');
});

test("strict code refuses through the own descriptor instead of the class setter", async () => {
  const module = await lower(
    "main.js",
    `"use strict";
${COUNTER}
const counter = new Counter();
Object.defineProperty(counter, "count", { get() { return 100; }, configurable: true });
counter["count"] = 5;
console.log(counter.count);
`,
  );
  const ir = text(module);
  expectOwnDescriptorWrite(ir);
  // Strict code hands every own descriptor to the runtime write, whose
  // refusal is the TypeError a getter-only or non-writable property raises.
  expect(ir).toContain('"then":[{"kind":"exprStmt","expr":{"kind":"libCall","fn":"dyn.bagSet"');
});

test("an own writable data property is written in place", async () => {
  const module = await lower(
    "main.js",
    `${COUNTER}
const counter = new Counter();
Object.defineProperty(counter, "count", { value: 5, writable: true, configurable: true });
counter["count"] += 2;
console.log(counter.count, counter.n);
`,
  );
  const ir = text(module);
  expectOwnDescriptorWrite(ir);
  expect(ir).toContain('"then":[{"kind":"if","cond":{"kind":"logical","op":"||"');
});

test("a right-hand side that defines the own property answers the write", async () => {
  const module = await lower(
    "main.js",
    `${COUNTER}
const counter = new Counter();
function defineOwn() {
  Object.defineProperty(counter, "count", { value: 7, writable: true, configurable: true });
  return 7;
}
counter.count = defineOwn();
console.log(counter.count, counter.n);
`,
  );
  const ir = text(module);
  expectOwnDescriptorWrite(ir);
  expectReceiverThenValueThenBag(ir);
});

test("a TypeScript class accessor keeps its declared setter", async () => {
  const module = await lower(
    "main.ts",
    `
class Counter {
  n = 0;
  get count(): number {
    return this.n;
  }
  set count(value: number) {
    this.n = value;
  }
}
const counter = new Counter();
counter.n = 1;
counter.count++;
console.log(counter.n, counter.count);
`,
  );
  const ir = text(module);
  expect(ir).not.toContain('"fn":"dyn.getOwnPropertyDescriptor"');
  expect(ir).not.toContain('"fn":"dyn.bagSet"');
});
