import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function programDir(
  source: string,
): Promise<{ dir: string; entry: string; outPath: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-int32-store-values-"));
  // `@scriptc/types` resolves through the workspace's node_modules.
  await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  const entry = join(dir, "main.ts");
  await writeFile(entry, source);
  return { dir, entry, outPath: join(dir, "main.ll") };
}

// A field whose every dynamic store writes a proven int32 keeps the i32
// store: a live view's commit converts with the checked int store, and a
// typed dispatch store of a `dyn` value converts the same way. A store that
// can hold any other value keeps the field a double, so Node's value
// survives.

const listSource = (store: string, annotation = "number"): string => `
import type { Int32 } from "@scriptc/types";

class Node {
  kind: number;
  constructor(kind: number) {
    this.kind = kind;
  }
}

class NodeList {
  pos: ${annotation};
  end: ${annotation};
  start: ${annotation};
  length: ${annotation};
  slots: Node[];

  constructor(pos: number, end: number, items: Node[], start = 0, length = -1) {
    this.pos = pos | 0;
    this.end = end | 0;
    this.slots = items;
    this.start = start | 0;
    const count = length < 0 ? items.length : length;
    this.length = count | 0;
  }

  at(index: number): Node {
    return this.slots[this.start + (index | 0)]!;
  }
}

function make(): NodeList {
  return new NodeList(0, 10, [new Node(1)], 0, 1);
}

const list = make();
const view: any = list;
${store}
console.log(list.pos, list.length, view.length);
`;

async function llvmOf(source: string): Promise<{ llvm: string; ok: boolean; diagnostics: string }> {
  const { dir, entry, outPath } = await programDir(source);
  try {
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.ok ? undefined : result.diagnostics)).toBe(true);
    return {
      llvm: await readFile(outPath, "utf8"),
      ok: result.ok,
      diagnostics: result.ok
        ? ""
        : result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function diagnosticsOf(source: string): Promise<string> {
  const { dir, entry, outPath } = await programDir(source);
  try {
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok).toBe(false);
    return result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function layoutOf(llvm: string): string {
  const line = /^%sc_o_NodeList = type [^\n]*/m.exec(llvm);
  expect(line, "no NodeList struct in the LLVM module").not.toBeNull();
  return line![0];
}

/** The function a live view of the class commits its fields with. */
function commitOf(llvm: string): string {
  const start = llvm.indexOf("materialize_commit(ptr %target, ptr %d) align 64 #0 { ; commit");
  expect(start, "no commit for the NodeList view").toBeGreaterThanOrEqual(0);
  return llvm.slice(start, llvm.indexOf("\n}", start));
}

test("an int32-only dynamic store keeps the field's i32 storage", async () => {
  const { llvm } = await llvmOf(listSource("view.length = 1000;"));
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  expect(layout).not.toContain("double");
  // The commit still converts with the checked int store.
  expect(commitOf(llvm)).toContain("llvm.fptosi.sat.i32.f64");
  expect(commitOf(llvm)).toContain("llvm.trap");
});

test("a dynamic store of a computed int32 keeps the field's i32 storage", async () => {
  const source = listSource(`
const next = list.length + 1;
view.length = next | 0;
`);
  const { llvm } = await llvmOf(source);
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  expect(layout).not.toContain("double");
});

test("a fractional dynamic store keeps the field a double", async () => {
  const { llvm } = await llvmOf(listSource("view.length = 1.5;"));
  expect(layoutOf(llvm)).toContain("double");
});

test("a dynamic store of an untyped value keeps the field a double", async () => {
  const source = listSource(`
function store(value: any): void {
  view.length = value;
}
store(1000);
`);
  const { llvm } = await llvmOf(source);
  expect(layoutOf(llvm)).toContain("double");
});

test("a store a helper receives from an int32 call site keeps the field", async () => {
  const source = listSource(`
function lengthOf(list: NodeList, delta: number): void {
  const untyped: any = list;
  untyped.length = (list.length + delta) | 0;
}
lengthOf(list, 1);
lengthOf(list, 2);
`);
  const { llvm } = await llvmOf(source);
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  expect(layout).not.toContain("double");
});

test("a helper called with a fractional value keeps the field a double", async () => {
  const source = listSource(`
function setLength(list: NodeList, value: number): void {
  const untyped: any = list;
  untyped.length = value;
}
setLength(list, 1000);
setLength(list, 1.5);
`);
  const { llvm } = await llvmOf(source);
  expect(layoutOf(llvm)).toContain("double");
});

test("an Int32 field accepts dynamic stores that only write int32s", async () => {
  const { llvm } = await llvmOf(listSource("view.length = 1000;", "Int32"));
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  expect(layout).not.toContain("double");
});

test("an Int32 field refuses a dynamic store of another value", async () => {
  const diagnostics = await diagnosticsOf(listSource("view.length = 1.5;", "Int32"));
  expect(diagnostics).toContain("SC7003");
  expect(diagnostics).toContain("a store to the field through a dynamic value is not checked");
  expect(diagnostics).toContain("NodeList.length");
});

test("a dynamic store of a literal outside int32 keeps the field a double", async () => {
  const { llvm } = await llvmOf(listSource("view.length = 4294967295;"));
  expect(layoutOf(llvm)).toContain("double");
});

test("a dynamic store at the int32 boundary keeps the field's i32 storage", async () => {
  const { llvm } = await llvmOf(listSource("view.length = 2147483647;"));
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  expect(layout).not.toContain("double");
});

test("an Int32 field refuses a dynamic store outside the int32 range", async () => {
  const diagnostics = await diagnosticsOf(listSource("view.length = 4294967295;", "Int32"));
  expect(diagnostics).toContain("SC7003");
  expect(diagnostics).toContain("NodeList.length");
});

test("a helper that rebinds its parameter keeps the field a double", async () => {
  // The call site passes an int32, but the store writes the rebound value.
  const source = listSource(`
function setLength(list: NodeList, value: any): void {
  value = 1.5;
  (list as any).length = value;
}
setLength(list, 1000);
`);
  const { llvm } = await llvmOf(source);
  expect(layoutOf(llvm)).toContain("double");
});

test("a helper whose closure rebinds its parameter keeps the field a double", async () => {
  const source = listSource(`
function setLength(list: NodeList, value: any): void {
  const rebind = (): void => {
    value = 1.5;
  };
  rebind();
  (list as any).length = value;
}
setLength(list, 1000);
`);
  const { llvm } = await llvmOf(source);
  expect(layoutOf(llvm)).toContain("double");
});

test("a virtual call reaching an override keeps the field a double", async () => {
  // The override's parameter is only directly called with an int32, but a
  // base-typed dispatch can pass it any number.
  const source = `
class Box {
  length: number = 0;
}
const box = new Box();
class Base {
  store(value: number): void {}
}
class Sub extends Base {
  override store(value: number): void {
    const untyped: any = box;
    untyped.length = value;
  }
}
const sub = new Sub();
sub.store(7);
function via(base: Base, value: number): void {
  base.store(value);
}
via(sub, 1.5);
console.log(box.length);
`;
  const { llvm } = await llvmOf(source);
  const layout = /^%sc_o_Box = type [^\n]*/m.exec(llvm);
  expect(layout, "no Box struct in the LLVM module").not.toBeNull();
  expect(layout![0]).toContain("double");
});

test("a branching forwarding chain resolves in linear time", async () => {
  // Every level forwards to the level below twice, so the caller graph holds
  // 2^depth paths to the store; a resolver that walks them all cannot finish.
  const depth = 26;
  const chain = [
    `function f0(value: any): void { const untyped: any = list; untyped.length = value; }`,
    ...Array.from(
      { length: depth },
      (_, level) =>
        `function f${level + 1}(value: any): void { f${level}(value); f${level}(value); }`,
    ),
    `f${depth}(1000);`,
  ].join("\n");
  const started = performance.now();
  const { llvm } = await llvmOf(listSource(chain));
  const elapsed = performance.now() - started;
  const layout = layoutOf(llvm);
  expect(layout).toMatch(/^%sc_o_NodeList = type \{ i64, i32, i32, i32, i32, ptr/);
  // The same program needs 2^26 parameter expansions without the memo.
  expect(elapsed).toBeLessThan(10_000);
}, 30_000);

test("a constructor called by new and super() keeps the field a double", async () => {
  // The super() call passes an int32, and a `new` of the same constructor
  // passes a fraction: every caller is an argument source.
  const source = `
class Box {
  length: number;
  constructor(value: any) {
    this.length = 0;
    (this as any).length = value;
  }
}
class Sub extends Box {
  constructor() {
    super(1);
  }
}
new Box(1);
new Box(2.5);
new Sub();
console.log(new Box(1).length, new Box(2.5).length);
`;
  const { llvm } = await llvmOf(source);
  const layout = /^%sc_o_Box = type [^\n]*/m.exec(llvm);
  expect(layout, "no Box struct in the LLVM module").not.toBeNull();
  expect(layout![0]).toContain("double");
});
