import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function layoutsOf(source: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-property-bag-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const llvm = await readFile(outPath, "utf8");
    return [...llvm.matchAll(/^%sc_o_(?:Base|Derived|Session|Holder) = type [^\n]*/gm)].map(
      (m) => m[0],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function layouts(body: string): Promise<string[]> {
  return layoutsOf(
    `
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
  describe(): string {
    return "base " + this.id;
  }
}
class Derived extends Base {
  extra: string;
  constructor(id: number) {
    super(id);
    this.extra = "x";
  }
  describe(): string {
    return "derived " + this.extra;
  }
}
function debug(x: unknown): string {
  if (typeof x !== "object" || x === null) return String(x);
  ${body}
}
const values: Base[] = [new Base(1), new Derived(2)];
for (const value of values) console.log(debug(value), value.describe());
`,
  );
}

test("instances read through unknown keep no property bag without dynamic stores", async () => {
  const types = await layouts(`
  let keys = "";
  for (const key in x) keys += key;
  return keys + Object.keys(x).join(",") + Object.prototype.toString.call(x);`);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).not.toContain("%dynProperties");
});

test("a dynamic store keeps the property bag of the classes it can reach", async () => {
  const types = await layouts(`
  (x as Record<string, unknown>)[String(Object.keys(x)[0])] = 1;
  return Object.keys(x).join(",");`);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).toContain("%dynProperties");
});

test("a length write through an array-typed value keeps no property bag", async () => {
  const types = await layoutsOf(`
import type { Worker } from "node:worker_threads";
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
class Derived extends Base {
  extra: string;
  constructor(id: number) {
    super(id);
    this.extra = "x";
  }
}
class Session {
  workers: Worker[] = [];
  finish(n: number): void {
    this.workers.length = n;
  }
}
function debug(x: unknown): string {
  if (typeof x !== "object" || x === null) return String(x);
  return Object.keys(x).join(",");
}
const values: Base[] = [new Base(1), new Derived(2)];
const session = new Session();
session.finish(2);
for (const value of values) console.log(debug(value), session.workers.length);
`);
  expect(types).toHaveLength(3);
  for (const type of types) expect(type).not.toContain("%dynProperties");
});

test("a length write through an untyped value keeps the property bag", async () => {
  const types = await layouts(`
  (x as any).length = 1;
  return Object.keys(x).join(",");`);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).toContain("%dynProperties");
});

test("a length write through an array-typed parameter keeps the property bag", async () => {
  const types = await layouts(`
  function resize(target: unknown[]): void {
    target.length = 1;
  }
  resize([x]);
  return Object.keys(x).join(",");`);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).toContain("%dynProperties");
});

test("a length write through an array-typed field a dynamic store filled keeps the property bag", async () => {
  const types = await layouts(`
  class Holder {
    items: unknown[] = [];
  }
  const holder = new Holder();
  (holder as any).items = x;
  holder.items.length = 1;
  return Object.keys(x).join(",");`);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).toContain("%dynProperties");
});
