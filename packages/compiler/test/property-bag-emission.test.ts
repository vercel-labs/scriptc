import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";
import { dynamicFieldStores } from "../src/ir/int32-slots.js";

async function llvmOf(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-property-bag-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function objectLayouts(llvm: string): string[] {
  return [...llvm.matchAll(/^%sc_o_(?:Base|Derived|Session|Holder) = type [^\n]*/gm)].map(
    (m) => m[0],
  );
}

async function layoutsOf(source: string): Promise<string[]> {
  return objectLayouts(await llvmOf(source));
}

function programOf(body: string): string {
  return `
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
`;
}

function layouts(body: string): Promise<string[]> {
  return layoutsOf(programOf(body));
}

test("an Error test of a value read through unknown keeps no property bag", async () => {
  const source = programOf(`
  if (x instanceof Error) return x.message;
  return "";`);
  const llvm = await llvmOf(source);
  expect(llvm).toContain("scr_dyn_inherits_error_prototype");
  const types = objectLayouts(llvm);
  expect(types).toHaveLength(2);
  for (const type of types) expect(type).not.toContain("%dynProperties");
});

function layoutOf(llvm: string, className: string): string {
  return new RegExp(`^%sc_o_${className} = type [^\\n]*`, "m").exec(llvm)?.[0] ?? "";
}

test("a dynamic store keeps the bag of the hierarchy it can reach, and no other", async () => {
  const llvm = await llvmOf(`
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
class Other {
  n: number;
  constructor(n: number) {
    this.n = n;
  }
}
function poke(value: Base): void {
  (value as any).extra = 1;
}
function describe(value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  return Object.keys(value).join(",");
}
const base = new Base(1);
const other = new Other(2);
poke(base);
console.log(describe(base), describe(other), other.n);
`);
  // The store reaches Base; Other is only read through unknown, so it
  // keeps no slot for a bag.
  expect(layoutOf(llvm, "Base")).toContain("%dynProperties");
  expect(layoutOf(llvm, "Other")).not.toContain("%dynProperties");
});

test("a dynamic store on a record keeps no property bag", async () => {
  const llvm = await llvmOf(`
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
function describe(value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  return Object.keys(value).join(",");
}
const holder: Record<string, unknown> = { a: 1 };
const keys = ["b"];
(holder as Record<string, unknown>)[keys[0]!] = 2;
const base = new Base(1);
console.log(describe(base), holder.a, holder.b);
`);
  // A record made dynamic is still a record: the store writes its own
  // entries, never an instance's bag.
  expect(layoutOf(llvm, "Base")).not.toContain("%dynProperties");
});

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

async function dynamicStoresOf(source: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dynamic-stores-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const ir = JSON.parse(await readFile(join(dir, "main.ir.json"), "utf8"));
    return [...dynamicFieldStores(ir).names].sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a length write on a local a value-position assignment replaced is a dynamic field store", async () => {
  const names = await dynamicStoresOf(`
class Gadget {
  length = 1.5;
}
const gadget: any = new Gadget();
function run(): void {
  let items: unknown[] = [];
  const set = (): void => { const held = (items = gadget); };
  set();
  items.length = 3;
  console.log((items as any).length);
}
run();`);
  expect(names).toContain("length");
});

test("a length write through a base-typed field a subclass store filled is a dynamic field store", async () => {
  const names = await dynamicStoresOf(`
class Gadget {
  length = 1.5;
}
class Base {
  items: unknown[] = [];
}
class Sub extends Base {}
const gadget: any = new Gadget();
const sub = new Sub();
sub.items = gadget;
(sub as Base).items.length = 3;
console.log((sub as Base).items.length);`);
  expect(names).toContain("length");
});

test("an Object.assign target keeps the bag its properties are copied into", async () => {
  const llvm = await llvmOf(`
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
const base: any = new Base(1);
Object.assign(base, { extra: 1 });
console.log(base.extra);
`);
  expect(layoutOf(llvm, "Base")).toContain("%dynProperties");
});

test("a Reflect.set receiver keeps the bag the property is defined on", async () => {
  const llvm = await llvmOf(`
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
const target: Record<string, unknown> = {};
const base: any = new Base(1);
Reflect.set(target, "extra", 1, base);
console.log(base.extra);
`);
  expect(layoutOf(llvm, "Base")).toContain("%dynProperties");
});

test("a Reflect.set through a plain receiver still drops the class target's bag", async () => {
  const llvm = await llvmOf(`
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}
const target: Record<string, unknown> = {};
const base: any = new Base(1);
Reflect.set(target, "extra", 1);
console.log(base.id);
`);
  // The store targets a record, so it reaches no class hierarchy: the class
  // still drops its bag even though it is boxed and read dynamically.
  expect(layoutOf(llvm, "Base")).not.toContain("%dynProperties");
});
