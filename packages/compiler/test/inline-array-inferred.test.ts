import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

// Inline array fields without an annotation (ir/inline-arrays.ts): an array
// field of a ProgramLifetime class that keeps the InlineArray rules keeps
// its elements in the instance; one that does not keeps an ordinary array,
// with no diagnostic. `readonly f: InlineArray<C>` stays the way to require
// the layout (SC7009).

const repoRoot = join(import.meta.dirname, "../../..");

const header = `
import type { ProgramLifetime } from "@scriptc/types";
`;

async function build(source: string): Promise<{
  ok: boolean;
  codes: string[];
  llvm: string;
  messages: string[];
  warnings: string[];
}> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-inline-inferred-"));
  try {
    await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, header + source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    const llvm = result.ok ? await readFile(outPath, "utf8") : "";
    return {
      ok: result.ok,
      codes: (result.diagnostics ?? []).map((d) => d.code),
      llvm,
      messages: (result.diagnostics ?? []).map((d) => d.message),
      warnings: (result.ok ? (result.warnings ?? []) : []).map((d) => `${d.code}: ${d.message}`),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const classes = `
class Item implements ProgramLifetime {
  readonly kind: number;
  constructor(kind: number) {
    this.kind = kind;
  }
}
class List implements ProgramLifetime {
  readonly pos: number;
  readonly items: readonly Item[];
  constructor(pos: number, items: readonly Item[]) {
    this.pos = pos;
    this.items = items;
  }
}
`;

// The inline layout applies to executables whose compact instances live in
// the low region: Linux and macOS, 64-bit.
const lowRegion =
  (process.platform === "linux" || process.platform === "darwin") &&
  (process.arch === "x64" || process.arch === "arm64");

function isInline(llvm: string): boolean {
  return (
    /^%sc_o_List = type \{ i32, i32, i32 \}/m.test(llvm) &&
    llvm.includes("define internal ptr @sc_new_List(i32 %inl.len)") &&
    llvm.includes("call void @scr_arr_copy_cref_tail(")
  );
}

test.runIf(lowRegion)("a field that keeps the rules keeps its elements inline", async () => {
  const { ok, llvm, messages } = await build(
    classes +
      `
function sum(list: List): number {
  let s = 0;
  for (const item of list.items) s += item.kind;
  return s + list.items[0]!.kind;
}
const list = new List(0, [new Item(1), new Item(2)]);
console.log(sum(list));
`,
  );
  expect(ok, messages.join("\n")).toBe(true);
  expect(isInline(llvm)).toBe(true);
});

test.runIf(lowRegion)("an ordinary array field is not inlined without proof", async () => {
  const { ok, llvm, codes, messages } = await build(
    classes +
      `
const a = new List(0, [new Item(1)]);
const b = new List(1, [new Item(2)]);
console.log(a.items === b.items);
`,
  );
  expect(ok, messages.join("\n")).toBe(true);
  expect(codes).not.toContain("SC7009");
  expect(isInline(llvm)).toBe(false);
  expect(llvm).toMatch(/^define internal ptr @sc_new_List\(\)/m);
  expect(llvm).not.toContain("call void @scr_arr_copy_cref_tail(");
});

test.runIf(lowRegion)("an array kept by the caller keeps the field ordinary", async () => {
  const { ok, llvm, codes, messages } = await build(
    classes +
      `
const shared = [new Item(1)];
const list = new List(0, shared);
shared.push(new Item(2));
console.log(list.items.length);
`,
  );
  expect(ok, messages.join("\n")).toBe(true);
  expect(codes).not.toContain("SC7009");
  expect(isInline(llvm)).toBe(false);
});

test.runIf(lowRegion)("a field declared by a subclass is inlined after super", async () => {
  const { ok, llvm, messages } = await build(
    `
class Pair implements ProgramLifetime {
  readonly kind: number;
  constructor(kind: number) {
    this.kind = kind;
  }
}
class Base implements ProgramLifetime {
  readonly pos: number;
  constructor(pos: number) {
    this.pos = pos;
  }
}
class Derived extends Base {
  readonly pairs: readonly Pair[];
  constructor(pos: number, pairs: readonly Pair[]) {
    super(pos);
    this.pairs = pairs;
  }
}
const list = new Derived(1, [new Pair(2), new Pair(3)]);
console.log(list.pos, list.pairs.length, list.pairs[0]!.kind);
`,
  );
  expect(ok, messages.join("\n")).toBe(true);
  expect(llvm).toContain("define internal ptr @sc_new_Derived(i32 %inl.len)");
  expect(llvm).toContain("call void @scr_arr_copy_cref_tail(");
});

test.runIf(lowRegion)("one inline array field per class hierarchy", async () => {
  const { ok, llvm, messages } = await build(`
class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}
class Base implements ProgramLifetime {
  readonly first: readonly Item[];
  constructor(first: readonly Item[]) {
    this.first = first;
  }
}
class Sub extends Base {
  readonly second: readonly Item[];
  constructor(first: readonly Item[], second: readonly Item[]) {
    super(first);
    this.second = second;
  }
}
const sub = new Sub([new Item(1)], [new Item(2), new Item(3)]);
console.log(sub.first.length, sub.second.length, sub.second[0]!.id);
`);
  expect(ok, messages.join("\n")).toBe(true);
  // `first` keeps the inherited count slot; `second` stays an ordinary
  // pointer, so the derived constructor does not overwrite the base layout
  // with a second inline field.
  expect(llvm).toMatch(/^%sc_o_Base = type \{ i32, i32 \}/m);
  expect(llvm).toMatch(/^%sc_o_Sub = type \{ i32, i32, i32 \}/m);
  expect(llvm).toContain("Base inline array count");
  expect(llvm).not.toContain("second inline array count");
});

test.runIf(lowRegion)("a copy that keeps holes is not inferred", async () => {
  const { ok, llvm, messages } = await build(`
class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}
class List implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
const sparse = new Array<Item>(3);
sparse[1] = new Item(7);
const list = new List(sparse.slice());
console.log(list.items.length, 1 in list.items, list.items[1]!.id);
`);
  expect(ok, messages.join("\n")).toBe(true);
  expect(isInline(llvm)).toBe(false);
});

test.runIf(lowRegion)("a kept caller array through a helper is not inferred", async () => {
  const { ok, llvm, messages } = await build(`
class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}
class List implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
function make(items: readonly Item[]): List {
  return new List(items);
}
const shared = [new Item(1)];
const list = make(shared);
shared.push(new Item(2));
console.log(list.items.length, list.items[1]!.id);
`);
  expect(ok, messages.join("\n")).toBe(true);
  expect(isInline(llvm)).toBe(false);
});

test.runIf(lowRegion)("a mapper-less Array.from copy is not inferred", async () => {
  const { ok, llvm, messages } = await build(`
class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}
class List implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
const sparse = Array.from<Item>({ length: 3 });
const list = new List(sparse.slice());
console.log(list.items.length, 0 in list.items);
`);
  expect(ok, messages.join("\n")).toBe(true);
  expect(isInline(llvm)).toBe(false);
});

test.runIf(lowRegion)("an element write through a field alias is not inferred", async () => {
  const { ok, llvm, messages } = await build(`
class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}
class List implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
class Holder {
  items: Item[] = [new Item(1), new Item(2)];
}
const holder = new Holder();
const alias = holder.items;
alias[5] = new Item(3);
const list = new List(holder.items.slice());
console.log(list.items.length, 5 in list.items, list.items[5]!.id);
`);
  expect(ok, messages.join("\n")).toBe(true);
  expect(isInline(llvm)).toBe(false);
});

test("an annotation without a ProgramLifetime class still reports", async () => {
  const { ok, codes, messages } = await build(
    `
import type { InlineArray } from "@scriptc/experimental";
class Item {
  readonly kind = 0;
}
class List {
  readonly items: InlineArray<Item>;
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
console.log(new List([new Item()]).items.length);
`,
  );
  expect(ok).toBe(false);
  expect(codes).toContain("SC7009");
  expect(messages.join("\n")).toContain("not ProgramLifetime");
});

test.runIf(lowRegion)("a write through the field keeps it ordinary", async () => {
  const { ok, llvm, codes, messages } = await build(
    classes +
      `
function grow(list: List): void {
  (list.items as Item[]).push(new Item(3));
}
const list = new List(0, [new Item(1)]);
grow(list);
console.log(list.items.length);
`,
  );
  expect(ok, messages.join("\n")).toBe(true);
  expect(codes).not.toContain("SC7009");
  expect(isInline(llvm)).toBe(false);
});
