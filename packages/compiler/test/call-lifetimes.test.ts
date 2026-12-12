import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import { analyzeCallLifetimes } from "../src/backend/llvm/call-lifetimes.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";
import { keepSetElementsBoxed } from "../src/backend/llvm/test-boxed-unions.js";
import { type IrModule, type IrFunction } from "../src/ir/ir.js";

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-call-lifetimes-"));
  try {
    const entry = join(dir, "main.ts"),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod = deserializeModule(await readFile(outPath, "utf8"));
    expect(validateModule(mod)).toEqual([]);
    return mod;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function fn(mod: IrModule, name: string): IrFunction {
  const found = mod.functions.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

function body(llvm: string, symbol: string): string {
  const found = new RegExp(`^define internal [^\\n]*@${symbol}(?:\\.i32)?\\([^]*?^}`, "m").exec(
    llvm,
  );
  expect(found, symbol).not.toBeNull();
  return found![0];
}

test("invocation-only callbacks use bounded environments through synchronous relays", async () => {
  const mod = await lower(`
function invoke(fn: (value: number) => number, value: number): number { return fn(value); }
function relay(fn: (value: number) => number, value: number): number { return invoke(fn, value); }
function work(seed: number): number {
  let total = seed;
  const result = relay((value) => { total += value; return total; }, 3);
  return result + total;
}
console.log(work(7));
`);
  const facts = analyzeCallLifetimes(new Map(mod.functions.map((item) => [item.name, item])));
  expect(facts.parameters.get("invoke")).toEqual(new Set([0]));
  expect(facts.parameters.get("relay")).toEqual(new Set([0]));
  const llvm = emitLlvmModule(mod);
  const work = body(llvm, "sc_f_work");
  expect(work).toContain("alloca { %ScrClosure, [1 x ptr] }");
  expect(work).toContain("alloca %ScrBox");
  expect(work).not.toContain("@scr_box_new");
  expect(work).not.toContain("@scr_closure_new");
  expect(work).toContain("@sc_retain_box");
  expect(work).toContain("@scr_box_release");
  expect(body(llvm, "sc_bf_invoke")).not.toContain("@scr_closure_retain");
});

test("capture payloads keep scope owners and nested escaping captures keep heap boxes", async () => {
  const mod = await lower(`
function invoke(fn: () => string): string { return fn(); }
function make(fn: () => (() => string)): () => string { return fn(); }
function local(seed: string): string {
  let value = seed;
  return invoke(() => { value += "!"; return value; });
}
function nested(seed: string): () => string {
  let value = seed;
  value += "?";
  return make(() => () => value);
}
function copied(seed: string): () => string {
  const value = seed + ".";
  return make(() => () => value);
}
console.log(local("a"), nested("b")(), copied("c")());
`);
  const llvm = emitLlvmModule(mod);
  const local = body(llvm, "sc_bf_local");
  expect(local).toContain("alloca %ScrBox");
  expect(local).not.toContain("@scr_box_new");
  expect(local).toContain("@scr_str_release");
  const nested = body(llvm, "sc_bf_nested");
  expect(nested).toContain("@scr_box_new");
  expect(nested).not.toContain("alloca %ScrBox");
  // A binding nothing rebinds has no box: the environments hold its value,
  // the frame's one by borrowing it and the escaping one with a reference.
  const copied = body(llvm, "sc_bf_copied");
  expect(copied).toContain("alloca { %ScrClosure, [0 x ptr], ptr, [1 x ptr] }");
  expect(llvm).toContain("@scr_closure_new_values");
  expect(copied).not.toContain("@scr_box_new");
  expect(copied).not.toContain("%ScrBox");
  expect(copied).not.toContain("@sc_retain_box");
});

test("escaping callbacks and dependency cycles with an escape retain heap environments", async () => {
  const mod = await lower(`
function keep(fn: () => number): () => number { return fn; }
function left(fn: () => number, depth: number): () => number {
  return depth > 0 ? right(fn, depth - 1) : keep(fn);
}
function right(fn: () => number, depth: number): () => number { return left(fn, depth); }
function work(value: number): number { return left(() => value, 2)(); }
console.log(work(9));
`);
  const facts = analyzeCallLifetimes(new Map(mod.functions.map((item) => [item.name, item])));
  for (const name of ["keep", "left", "right"])
    expect(facts.parameters.get(name)?.has(0)).not.toBe(true);
  const work = body(emitLlvmModule(mod), "sc_f_work");
  expect(work).toContain("@scr_closure_new");
  expect(work).not.toContain("alloca { %ScrClosure");
});

test("callback environment storage has a per-function bound and a heap fallback", async () => {
  const calls = Array.from({ length: 100 }, () => "total += invoke(() => captured);").join("\n");
  const mod = await lower(`
function invoke(fn: () => number): number { return fn(); }
function work(seed: number): number { let captured = seed; captured++; let total = 0; ${calls} return total; }
function copies(seed: number): number { const captured = seed; let total = 0; ${calls} return total; }
console.log(work(3), copies(3));
`);
  const llvm = emitLlvmModule(mod);
  const work = body(llvm, "sc_f_work");
  const slots = work.match(/alloca \{ %ScrClosure, \[1 x ptr\] \}/g) ?? [];
  expect(slots.length).toBeGreaterThan(0);
  expect(slots.length * 48).toBeLessThanOrEqual(4096);
  expect(work).toContain("alloca %ScrBox");
  expect(work).toContain("@scr_closure_new");
  // Environments that hold a copy of the value share the bound; they have
  // one more word, and no box.
  const copies = body(llvm, "sc_f_copies");
  const values =
    copies.match(/alloca \{ %ScrClosure, \[0 x ptr\], ptr, \[0 x ptr\], double \}/g) ?? [];
  expect(values.length).toBeGreaterThan(0);
  expect(values.length * 72).toBeLessThanOrEqual(4096);
  expect(copies).not.toContain("%ScrBox");
  expect(copies).toContain("@scr_closure_new_values");
});

test("capture bindings have an independent stack budget", async () => {
  const calls = Array.from(
    { length: 50 },
    (_, i) => `let value${i} = seed; value${i}++; total += invoke(() => value${i});`,
  ).join("\n");
  const mod = await lower(`
function invoke(fn: () => number): number { return fn(); }
function work(seed: number): number { let total = 0; ${calls} return total; }
console.log(work(3));
`);
  const work = body(emitLlvmModule(mod), "sc_f_work");
  const slots = work.match(/alloca %ScrBox/g) ?? [];
  expect(slots.length).toBeGreaterThan(0);
  expect(slots.length * 48).toBeLessThanOrEqual(2048);
  expect(work).toContain("@scr_box_new");
});

test("shared switch declarations keep resettable heap capture slots", async () => {
  const mod = await lower(`
function invoke(fn: () => string): string { return fn(); }
function work(values: number[]): void {
  for (const value of values) {
    switch (value) {
      case 0:
        const message = "case-" + String(value);
        console.log(invoke(() => message));
      case 1:
        console.log(value);
    }
  }
}
work([0, 1]);
`);
  const work = body(emitLlvmModule(mod), "sc_bf_work");
  expect(work).toContain("@scr_box_new");
  expect(work).not.toContain("alloca %ScrBox");
  expect(work).toContain("alloca { %ScrClosure");
});

test("ordinary source helper parameters admit local array boxes after serialization", async () => {
  const mod = await lower(`
class Item { value: number; constructor(value: number) { this.value = value; } }
function read(item: Item): number { return item.value; }
function relay(item: Item): number { return read(item); }
function work(items: Item[]): number {
  const item = items[0];
  return relay(item);
}
console.log(work([new Item(7)]));

// The Set's element union stays a tagged box under keepSetElementsBoxed,
// so the stack-box paths stay exercised; nullable pointers bypass them.
const keepBoxed = new Set<Item | undefined>();
void keepBoxed;
`);
  const reader = fn(mod, "read");
  expect(reader.params[0]!.type.kind).toBe("union");
  expect(reader.locals.find((local) => local.id === reader.params[0]!.localId)?.mutable).toBe(true);
  const facts = analyzeCallLifetimes(new Map(mod.functions.map((item) => [item.name, item])));
  expect(facts.parameters.get("read")).toEqual(new Set([0]));
  expect(facts.parameters.get("relay")).toEqual(new Set([0]));
  const llvm = emitLlvmModule(mod, keepSetElementsBoxed(mod));
  const work = body(llvm, "sc_bf_work");
  expect(work).toContain("alloca %ScrUnion");
  expect(work).toContain("@sc_bf_relay");
  expect(work).not.toContain("@scr_union_release");
  expect(body(llvm, "sc_bf_relay")).not.toContain("@scr_union_retain");
});

test("source assignments prevent borrowed parameter lowering", async () => {
  const mod = await lower(`
class Item { value: number; constructor(value: number) { this.value = value; } }
function read(item: Item): number {
  item = new Item(9);
  return item.value;
}
function work(items: Item[]): number { const item = items[0]; return read(item); }
console.log(work([new Item(7)]));
`);
  const facts = analyzeCallLifetimes(new Map(mod.functions.map((item) => [item.name, item])));
  expect(facts.parameters.has("read")).toBe(false);
  expect(body(emitLlvmModule(mod), "sc_bf_work")).not.toContain("alloca %ScrUnion");
});

test("virtual families share promoted parameter representations without affecting unrelated methods", async () => {
  const mod = await lower(`
class Item { value = 7; }
class Base { read(item: Item): number { return item.value; } }
class Child extends Base { read(item: Item): number { return item.value + 1; } }
class Grandchild extends Child { read(item: Item): number { return item.value + 2; } }
class Other { read(item: Item): number { return item.value + 3; } }
function invoke(reader: Base, items: Item[]): number { const item = items[0]; return reader.read(item); }
console.log(invoke(new Base(), [new Item()]), invoke(new Child(), [new Item()]));
console.log(invoke(new Grandchild(), [new Item()]), new Other().read(new Item()));
`);
  const base = fn(mod, "%Base.read").params[1]!.type;
  expect(base.kind).toBe("union");
  expect(fn(mod, "%Child.read").params[1]!.type).toEqual(base);
  expect(fn(mod, "%Grandchild.read").params[1]!.type).toEqual(base);
  expect(fn(mod, "%Other.read").params[1]!.type.kind).toBe("object");
});

test("promotion reaches downstream helpers and returned values in every override", async () => {
  const mod = await lower(`
class Item { value = 11; }
function first(item: Item): Item { return item; }
function second(item: Item): Item { return item; }
class Base { keep(item: Item): Item { return first(item); } }
class Child extends Base { keep(item: Item): Item { return second(item); } }
function invoke(reader: Base, items: Item[]): Item { const item = items[0]; return reader.keep(item); }
console.log(invoke(new Base(), [new Item()]).value, invoke(new Child(), [new Item()]).value);
`);
  const base = fn(mod, "%Base.keep");
  const child = fn(mod, "%Child.keep");
  expect(base.params[1]!.type.kind).toBe("union");
  expect(child.params[1]!.type).toEqual(base.params[1]!.type);
  expect(child.returnType).toEqual(base.returnType);
  expect(fn(mod, "first").params[0]!.type).toEqual(fn(mod, "second").params[0]!.type);
  expect(fn(mod, "first").returnType).toEqual(fn(mod, "second").returnType);
});

test("promotion follows individual positions through abstract and concrete implementations", async () => {
  const mod = await lower(`
class Item { value = 13; }
abstract class Base { abstract read(left: Item, right: Item): number; }
class First extends Base { read(left: Item, right: Item): number { return left.value + right.value; } }
class Second extends Base { read(left: Item, right: Item): number { return left.value - right.value; } }
function invoke(reader: Base, items: Item[]): number { const item = items[0]; return reader.read(item, new Item()); }
console.log(invoke(new First(), [new Item()]), invoke(new Second(), [new Item()]));
`);
  const first = fn(mod, "%First.read"),
    second = fn(mod, "%Second.read");
  expect(first.params[1]!.type.kind).toBe("union");
  expect(second.params[1]!.type).toEqual(first.params[1]!.type);
  expect(first.params[2]!.type.kind).toBe("object");
  expect(second.params[2]!.type).toEqual(first.params[2]!.type);
});

test("heap borrowing preserves owned returns and independently retained stored values", async () => {
  const mod = await lower(`
class Item { value = 13; }
function keep(item: Item, items: Item[]): Item { items.push(item); return item; }
function relay(item: Item, items: Item[]): Item { return keep(item, items); }
function work(): number { let item = new Item(); let items: Item[] = []; const result = relay(item, items); return result.value + items.length; }
console.log(work());
`);
  const facts = analyzeCallLifetimes(new Map(mod.functions.map((item) => [item.name, item])));
  // #4878 moves a returned parameter instead of retaining it: `keep` consumes
  // `item` (its caller transfers that reference into the result, and the
  // stored element keeps the one retain), so only the array is borrowed.
  expect(facts.borrowed.get("keep")).toEqual(new Set([1]));
  expect(facts.borrowed.get("relay")).toEqual(new Set([0, 1]));
  expect(facts.parameters.has("keep")).toBe(false);
  const llvm = emitLlvmModule(mod);
  // An append only adds an edge, so `keep` preserves every heap edge, borrows
  // every reference parameter and returns one of them: it is a borrowed-return
  // function. Its body retains only the element stored into the array; the
  // returned parameter goes back +0 (the caller still owns it) and the owned
  // adapter retains it before releasing its parameters.
  const keep = body(llvm, "sc_bf_keep");
  expect(keep.match(/@sc_retain_Item/g)).toHaveLength(1);
  expect(keep).not.toContain("@scr_arr_retain_v");
  expect(keep).not.toContain("@scr_arr_release");
  const relay = body(llvm, "sc_bf_relay");
  // #4878: keep returns the moved parameter, so relay's call is the
  // ordinary moved-result call (no borrowed-result annotation).
  expect(relay).toMatch(/call ptr @sc_bf_keep\([^)]*\)/);
  // relay borrows `item`; keep moves it, so relay owns one reference of its
  // own to hand over (the move), and the array passes through borrowed.
  expect(relay.match(/@sc_retain_Item/g)).toHaveLength(1);
  expect(relay).not.toContain("@scr_arr_retain_v");
  // #4878: keep is a borrowed function that moves its returned parameter;
  // the owned adapter forwards to it and releases the borrowed array (the
  // item reference passes through to the result the caller owns).
  const owned = body(llvm, "sc_f_keep");
  expect(owned).toMatch(/call ptr @sc_bf_keep\(/);
  expect(owned).toContain("@scr_arr_release");
  expect(owned).not.toContain("@sc_retain_Item");
});

test("stable collection operands borrow roots while insertion still transfers payload owners", async () => {
  const mod = await lower(`
class Item { value = 3; }
function work(items: Item[], map: Map<string, Item>, keys: Set<string>, bytes: Uint8Array, item: Item, key: string): number {
  items.push(item);
  items[0] = item;
  map.set(key, item);
  keys.add(key);
  bytes.fill(7);
  const copied = bytes.subarray(0, 1);
  return items.length + map.size + keys.size + copied[0];
}
console.log(work([], new Map<string, Item>(), new Set<string>(), new Uint8Array(2), new Item(), "one"));
`);
  for (const pointerBits of [32, 64] as const) {
    const ir = body(emitLlvmModule(mod, { pointerBits }), "sc_bf_work");
    expect(ir).not.toMatch(/@scr_(arr|map|bytes|str)_retain_v/);
    expect(ir.match(/@sc_retain_Item/g)).toHaveLength(3);
    expect(ir).toContain("@scr_bytes_subarray");
    expect(ir).toContain("@scr_bytes_release");
  }
});

test("lexical aliases borrow stable owners while returned aliases retain independently", async () => {
  const mod = await lower(`
class Item { value = 5; }
function alias(item: Item): Item { const first = item; const second = first; return second; }
function snapshot(item: Item): Item { const saved = item; item = new Item(); return saved; }
console.log(alias(new Item()).value, snapshot(new Item()).value);
`);
  const llvm = emitLlvmModule(mod);
  // The aliases borrow the parameter, and so does the result: the borrowing
  // body returns it without a reference and the owned adapter retains it.
  const alias = body(llvm, "sc_bf_alias");
  expect(alias).not.toContain("@sc_retain_Item");
  expect(alias).not.toContain("@sc_release_Item");
  expect(body(llvm, "sc_f_alias").match(/@sc_retain_Item/g)).toHaveLength(1);
  // The rebound parameter keeps borrowing (its new value lives in an owner
  // slot), but the alias saved before the rebinding must own its value.
  // `new Item()` calls the borrowed constructor body, so no retain transfers
  // the fresh instance into it. The saved alias retains once, and `return
  // saved` moves that owned scope entry into the result instead of retaining
  // it again and releasing the local at scope exit: the only releases are the
  // rebound parameter's owner slot (before the store and at exit).
  const snapshot = body(llvm, "sc_bf_snapshot");
  expect(snapshot.match(/@sc_retain_Item/g)).toHaveLength(1);
  expect(snapshot).toContain("@sc_bf__x25_Item_constructor");
  expect(snapshot.match(/@sc_release_Item/g)).toHaveLength(2);
  expect(snapshot).toMatch(/(%t\d+) = load ptr, ptr %sc_l_saved_0\n[^]*ret ptr \1\n/);
});

test("unchanged captured parameters are copied by closures and boxed only for an adapter", async () => {
  const mod = await lower(`
function invoke(fn: (value: number) => number, value: number): number { return fn(value); }
function framed(seed: number, label: string): number {
  return invoke((value) => value + seed + label.length, 3);
}
function deferred(options: { limit: number }, skip: boolean): () => number {
  if (skip) return () => -1;
  return () => options.limit;
}
function rebound(count: number): () => number {
  const read = () => count;
  count++;
  return read;
}
function wide(fn: (a: number, b: number) => number): number { return fn(1, 2); }
function adapted(fn: (a: number) => number, skip: boolean): number {
  if (skip) return 0;
  return wide(fn);
}
console.log(framed(1, "ab"), deferred({ limit: 4 }, false)(), deferred({ limit: 4 }, true)(), rebound(5)());
console.log(adapted((a) => a, false));
`);
  const llvm = emitLlvmModule(mod);
  // The entry block runs on every call; the lazy box is created later.
  const entry = (text: string): string => {
    const labels = [...text.matchAll(/^[\w.]+:$/gm)];
    return labels.length > 1 ? text.slice(0, labels[1]!.index) : text;
  };
  // Never-rebound captured parameters are borrowed, so their bodies are
  // the direct-call entry points. Their closures copy the value: no box.
  const framed = body(llvm, "sc_bf_framed");
  expect(framed).not.toContain("%ScrBox");
  expect(framed).not.toContain("@scr_closure_new");
  const deferred = body(llvm, "sc_bf_deferred");
  expect(deferred).not.toContain("@scr_box_new");
  expect(deferred).toContain("@scr_closure_new_values");
  // A signature adapter holds the function it forwards to in a box, which
  // the runtime reads: that box is made when the adapter is.
  const lazy = llvm.split(/^define /m).filter((text) => text.includes("lazy.box"));
  expect(lazy.length).toBeGreaterThan(0);
  for (const text of lazy) {
    expect(entry(text)).not.toContain("@scr_box_new");
    expect(text).toContain("@scr_box_new");
  }
  expect(entry(body(llvm, "sc_f_rebound"))).toContain("@scr_box_new");
});
