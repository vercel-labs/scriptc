import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import * as ts from "../../ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "../../ts7/source-parser-node.js";
import { Lowerer } from "../lowerer.js";
import { compile, deserializeModule } from "../../../index.js";
import type { IrExpr, IrModule, IrStmt } from "../../../ir/ir.js";
import { everyExprChild, everyStmtChild } from "../../../ir/traverse.js";
import { jsSourcePatchesCollectionPrototype } from "./collection-methods.js";

afterAll(closeSourceParser);

function context(source: string) {
  const file = parseSourceFile("collections.js", source, "js");
  const lowerer = new Lowerer({ getTypeChecker: () => ({}) } as unknown as ts.Program, file, []);
  let constructor: ts.NewExpression | undefined;
  ts.walkPreorder(file, (node) => {
    if (!constructor && ts.isNewExpression(node)) constructor = node;
  });
  if (!constructor) throw new Error("fixture has no constructor");
  return { lowerer, constructor };
}

test("a file that never patches a collection prototype is scanned once", () => {
  // Every write target below `Other.prototype` reaches the prototype test, so
  // the number of `stdlibGlobalMember` calls counts the file's scans.
  const writes = Array.from({ length: 25 }, (_, i) => `Other.prototype.m${i} = ${i};`).join("\n");
  const { lowerer, constructor } = context(
    `class Other {}\n${writes}\nconst set = new Set([1]);\n`,
  );
  const member = vi.spyOn(lowerer, "stdlibGlobalMember").mockReturnValue(null);
  expect(jsSourcePatchesCollectionPrototype(lowerer, constructor, "Set")).toBe(false);
  const scanned = member.mock.calls.length;
  // One scan looks at each write site at most once.
  expect(scanned).toBeGreaterThan(0);
  expect(scanned).toBeLessThanOrEqual(25);
  for (let i = 0; i < 20; i++)
    expect(jsSourcePatchesCollectionPrototype(lowerer, constructor, "Set")).toBe(false);
  expect(member.mock.calls.length).toBe(scanned);
});

test("a file that patches a collection prototype answers from the first scan", () => {
  const { lowerer, constructor } = context(`Set.prototype.add = function () {};\nnew Set([1]);\n`);
  const member = vi.spyOn(lowerer, "stdlibGlobalMember").mockReturnValue("prototype");
  expect(jsSourcePatchesCollectionPrototype(lowerer, constructor, "Set")).toBe(true);
  const scanned = member.mock.calls.length;
  expect(scanned).toBe(1);
  for (let i = 0; i < 20; i++)
    expect(jsSourcePatchesCollectionPrototype(lowerer, constructor, "Set")).toBe(true);
  expect(member.mock.calls.length).toBe(scanned);
});

/** `source` as `main.<extension>`, lowered to its IR module. */
async function moduleFor(source: string, extension: "js" | "ts"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-collection-lookup-"));
  try {
    const entry = join(dir, `main.${extension}`);
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    // The differential corpus programs (tests/corpus/collection-nullish-lookup-keys.js,
    // tests/corpus/collection-dynamic-lookup-keys.ts) build this IR through the
    // backend; these cases pin its shape.
    return deserializeModule(await readFile(output, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every expression of a module, in emission order. */
function expressions(module: IrModule): IrExpr[] {
  const found: IrExpr[] = [];
  const expr = (e: IrExpr): boolean => {
    found.push(e);
    return everyExprChild(e, expr, stmt);
  };
  const stmt = (s: IrStmt): boolean => everyStmtChild(s, expr, stmt);
  for (const fn of module.functions) for (const bodyStmt of fn.body) stmt(bodyStmt);
  return found;
}

/** The expressions of `module` of one kind, narrowed to that kind. */
type OfKind<K extends IrExpr["kind"]> = Extract<IrExpr, { kind: K }>;

function ofKind<K extends IrExpr["kind"]>(module: IrModule, kind: K): OfKind<K>[] {
  return expressions(module).filter((e): e is OfKind<K> => e.kind === kind);
}

/** Every collection lookup intrinsic of a module, in emission order. */
function lookups(module: IrModule): (OfKind<"setIntrinsic"> | OfKind<"mapIntrinsic">)[] {
  return expressions(module).filter(
    (e): e is OfKind<"setIntrinsic"> | OfKind<"mapIntrinsic"> =>
      e.kind === "setIntrinsic" || e.kind === "mapIntrinsic",
  );
}

/** Every nullish guard lowerCollectionLookup emits: a test whose `then`
 * branch is the method's miss result and whose `else_` is the intrinsic. */
function guards(module: IrModule): OfKind<"ternary">[] {
  return expressions(module).filter(
    (e): e is OfKind<"ternary"> =>
      e.kind === "ternary" &&
      e.cond.kind === "unionIsTag" &&
      (e.else_.kind === "setIntrinsic" || e.else_.kind === "mapIntrinsic"),
  );
}

/** Whether the module holds the checked key conversion's TypeError for a
 * nullish arm — the throw the miss branch replaces. */
function throwsOnNullishKey(module: IrModule): boolean {
  return JSON.stringify(module).includes("is not representable");
}

/** Every dynamic-kind guard lowerCollectionLookup emits for a lookup argument
 * whose type only the runtime knows: a kind test whose `then` branch is the
 * intrinsic and whose `else_` is the method's miss result. */
function kindGuards(module: IrModule): OfKind<"ternary">[] {
  return expressions(module).filter(
    (e): e is OfKind<"ternary"> =>
      e.kind === "ternary" &&
      (e.cond.kind === "dynTest" || (e.cond.kind === "logical" && e.cond.op === "||")) &&
      (e.then.kind === "setIntrinsic" || e.then.kind === "mapIntrinsic"),
  );
}

/** The lookup a kind guard's hit branch calls. */
function guardLookup(guard: OfKind<"ternary">): OfKind<"setIntrinsic"> | OfKind<"mapIntrinsic"> {
  const lookup = guard.then;
  if (lookup.kind !== "setIntrinsic" && lookup.kind !== "mapIntrinsic")
    throw new Error("a kind guard's hit branch is not a collection lookup");
  return lookup;
}

/** The runtime kind tests of a guard's condition, in emission order. */
function guardTests(guard: OfKind<"ternary">): string[] {
  const tests: string[] = [];
  const collect = (e: IrExpr): void => {
    if (e.kind === "dynTest") tests.push(e.test);
    else if (e.kind === "logical") {
      collect(e.left);
      collect(e.right);
    }
  };
  collect(guard.cond);
  return tests;
}

test("a nullish key answers false instead of throwing the key conversion", async () => {
  const module = await moduleFor(
    `const verbs = new Set(['add']);
function maybe(flag) { return flag ? null : 'add'; }
console.log(verbs.has(maybe(true)), verbs.delete(maybe(true)));`,
    "js",
  );
  expect(throwsOnNullishKey(module)).toBe(false);
  const found = lookups(module);
  expect(found).toHaveLength(2);
  for (const lookup of found) {
    // The intrinsic takes the checked narrowing only, so every arm reaching it
    // is one the element type holds.
    expect(lookup.kind).toBe("setIntrinsic");
    expect(lookup.args[0]!.kind).toBe("unionNarrow");
    expect(lookup.args[0]!.type.kind).toBe("string");
  }
  const branch = guards(module);
  expect(branch).toHaveLength(2);
  for (const guard of branch) {
    // The null arm answers false; the string arm reaches the intrinsic.
    expect(guard.cond).toMatchObject({ tag: 0, negated: false });
    expect(guard.then).toMatchObject({ kind: "boolLit", value: false });
    expect(guard.else_.kind).toBe("setIntrinsic");
    expect(guard.type.kind).toBe("bool");
  }
});

test("Map.get answers undefined for the nullish arm", async () => {
  const module = await moduleFor(
    `const counts = new Map([['add', 1]]);
function maybe(flag) { return flag ? null : 'add'; }
console.log(counts.get(maybe(true)));`,
    "js",
  );
  expect(throwsOnNullishKey(module)).toBe(false);
  expect(lookups(module)).toHaveLength(1);
  const branch = guards(module);
  expect(branch).toHaveLength(1);
  const guard = branch[0]!;
  // The miss is the result union's own undefined arm, the type Map.get
  // declares (`V | undefined`), and it is the branch's type.
  const miss = guard.then;
  expect(miss.kind).toBe("unionWrap");
  expect(miss.type).toEqual(guard.type);
  expect(JSON.stringify(miss)).toContain('"unit":"undefined"');
  expect(guard.else_).toMatchObject({ kind: "mapIntrinsic", method: "get" });
});

test("an argument no key can match still evaluates its receiver and itself", async () => {
  const module = await moduleFor(
    `function make() { console.log('make'); return new Set(['a']); }
function key() { console.log('key'); return null; }
console.log(make().has(key()));`,
    "js",
  );
  expect(throwsOnNullishKey(module)).toBe(false);
  // No intrinsic at all: the call only evaluates its operands.
  expect(lookups(module)).toHaveLength(0);
  const [seq] = ofKind(module, "seqExpr");
  expect(seq).toBeDefined();
  expect(seq!.result).toMatchObject({ kind: "boolLit", value: false });
  // The receiver is read first, into a slot the skipped branch keeps alive,
  // and the argument is evaluated once as a statement of its own.
  expect(seq!.stmts[0]!.kind).toBe("varDecl");
  expect(JSON.stringify(seq!.stmts[0])).toContain('"localId":"%lookupReceiver');
  expect(JSON.stringify(seq!.stmts[0])).toContain('"callee":"make"');
  expect(seq!.stmts.length).toBe(2);
  expect(seq!.stmts[1]!.kind).toBe("exprStmt");
  expect(JSON.stringify(seq!.stmts[1])).toContain('"callee":"key"');
});

test("a key type that holds the unit keeps the plain lookup", async () => {
  const module = await moduleFor(
    `const nullable = new Set<string | null>(['a', null]);
const keys = new Map<string | null, number>([[null, 1]]);
const key: string | null = null;
console.log(nullable.has(key), keys.get(key));`,
    "ts",
  );
  expect(throwsOnNullishKey(module)).toBe(false);
  const found = lookups(module);
  expect(found).toHaveLength(2);
  // The key type's own null arm needs no branch: the intrinsic takes the
  // narrowed key directly.
  for (const lookup of found) expect(lookup.args[0]!.kind).not.toBe("ternary");
  expect(guards(module)).toHaveLength(0);
});

test("a key that replaces the receiver looks in the Set the call started with", async () => {
  const module = await moduleFor(
    `let verbs = new Set(['add']);
function key(hit) { verbs = new Set(['remove']); return hit ? 'add' : null; }
console.log(verbs.has(key(true)));
console.log(verbs.has(key(false)));`,
    "js",
  );
  expect(throwsOnNullishKey(module)).toBe(false);
  const branch = guards(module);
  expect(branch).toHaveLength(2);
  for (const guard of branch) {
    // The miss arm answers false ...
    expect(guard.then).toMatchObject({ kind: "boolLit", value: false });
    // ... and the hit arm looks in the snapshot, not in the variable the key
    // just reassigned.
    expect(guard.else_.kind).toBe("setIntrinsic");
    if (guard.else_.kind !== "setIntrinsic") continue;
    expect(guard.else_.receiver.kind).toBe("varRef");
    expect(JSON.stringify(guard.else_.receiver)).toContain('"localId":"%lookupReceiver');
    // The snapshot is read first and the key second: the receiver is evaluated
    // before the argument that may write it, as the call is.
    const seq = ofKind(module, "seqExpr").find((e) => e.result === guard);
    expect(seq).toBeDefined();
    const stmts = seq?.stmts ?? [];
    expect(stmts[0]?.kind).toBe("varDecl");
    expect(JSON.stringify(stmts[0])).toContain('"localId":"%lookupReceiver');
    expect(stmts.length).toBe(2);
    expect(JSON.stringify(stmts[1])).toContain('"callee":"key"');
  }
});

test("a read-only key keeps the direct receiver", async () => {
  const module = await moduleFor(
    `const verbs = new Set(['add']);
function parseVerb(command) { return command.includes('-c') ? null : 'add'; }
const verb = parseVerb('git -c x');
console.log(verbs.has(verb));`,
    "js",
  );
  const branch = guards(module);
  expect(branch).toHaveLength(1);
  const lookup = branch[0]!.else_;
  expect(lookup.kind).toBe("setIntrinsic");
  // The argument only reads, so it cannot change what the receiver read yields
  // and no snapshot is taken.
  if (lookup.kind === "setIntrinsic") expect(lookup.receiver.kind).toBe("varRef");
  expect(JSON.stringify(module)).not.toContain("%lookupReceiver");
});

test("an `any` key tests its runtime kind and answers the miss for another kind", async () => {
  const module = await moduleFor(
    `const verbs = new Set<string>(['add']);
const counts = new Map<string, number>([['add', 1]]);
const missing: any = undefined;
console.log(verbs.has(missing), counts.get(missing));`,
    "ts",
  );
  const branch = kindGuards(module);
  expect(branch).toHaveLength(2);
  const [set, map] = branch as [OfKind<"ternary">, OfKind<"ternary">];
  // The key type is a string, so only a string reaches the lookup: the miss
  // answers undefined, null and every other kind without converting it.
  expect(guardTests(set!)).toEqual(["string"]);
  expect(guardTests(map!)).toEqual(["string"]);
  expect(set!.else_).toMatchObject({ kind: "boolLit", value: false });
  expect(map!.else_).toMatchObject({ kind: "unionWrap" });
  expect(map!.else_.type).toEqual(map!.type);
  for (const guard of branch) {
    const intrinsic = guardLookup(guard);
    expect(intrinsic.kind).toBe(guard === set ? "setIntrinsic" : "mapIntrinsic");
    // Only the branch's proven kind reaches the checked conversion.
    expect(intrinsic.args[0]!.kind).toBe("dynCheck");
    expect(intrinsic.args[0]!.type.kind).toBe("string");
  }
  // No argument the key type can hold is compared without the test in front
  // of it.
  expect(lookups(module)).toHaveLength(2);
});

test("a typed key of another kind answers the miss instead of converting", async () => {
  const module = await moduleFor(
    `const counts = new Map([['add', 1]]);
function parseCount(command) { return command.includes('-d') ? 2 : undefined; }
const count = parseCount('git -d x');
console.log(counts.get(count), counts.has(count), counts.delete(count));`,
    "js",
  );
  // Neither arm of `number | undefined` can equal a `string` key, so every
  // lookup answers the miss: the number is never converted, and no deferred
  // union-conversion refusal reaches the program.
  expect(lookups(module)).toHaveLength(0);
  expect(throwsOnNullishKey(module)).toBe(false);
});

test("a union key keeps the lookup for the arm the key type holds", async () => {
  const module = await moduleFor(
    `const counts = new Map([['add', 1]]);
function key(command) { return command.includes('-c') ? 1 : 'add'; }
const k = key('add');
console.log(counts.get(k));`,
    "js",
  );
  const [guard] = guards(module);
  expect(guard).toBeDefined();
  // The number arm cannot be a key: the guard answers the miss for it and only
  // the string arm reaches the lookup.
  expect(guard!.then.kind).not.toBe("mapIntrinsic");
  expect(guard!.else_.kind).toBe("mapIntrinsic");
  expect(throwsOnNullishKey(module)).toBe(false);
});

test("a union of primitive key types tests every kind it holds", async () => {
  const module = await moduleFor(
    `const mixed = new Map<string | number, string>([['a', 'str']]);
const nullable = new Map<string | null, number>([[null, 1]]);
const key: any = 2;
const missing: any = null;
console.log(mixed.get(key), nullable.get(missing));`,
    "ts",
  );
  const branch = kindGuards(module);
  expect(branch).toHaveLength(2);
  const [mixed, nullable] = branch as [OfKind<"ternary">, OfKind<"ternary">];
  expect(new Set(guardTests(mixed!))).toEqual(new Set(["string", "number"]));
  // A key type that holds the unit tests it too: the null key still matches.
  expect(new Set(guardTests(nullable!))).toEqual(new Set(["string", "null"]));
  for (const guard of branch) expect(guardLookup(guard).args[0]!.type.kind).toBe("union");
});

test("a reference key type keeps the ordinary dynamic conversion", async () => {
  const module = await moduleFor(
    `const m = new Map<{ a: number }, number>([[{ a: 1 }, 2]]);
const k: any = { a: 1 };
console.log(m.get(k));`,
    "ts",
  );
  // No runtime kind test recognizes a record, so the checked conversion stays
  // in front of the lookup and the branch is not emitted.
  expect(kindGuards(module)).toHaveLength(0);
  const found = lookups(module);
  expect(found).toHaveLength(1);
  expect(found[0]!.args[0]!.kind).toBe("dynCheck");
  expect(found[0]!.args[0]!.type.kind).toBe("record");
});

test("a dynamic key is evaluated once, after the receiver", async () => {
  const module = await moduleFor(
    `const verbs = new Set<string>(['add']);
function get() { return verbs; }
function key(): any { return 'add'; }
console.log(get().has(key()));`,
    "ts",
  );
  const [branch] = kindGuards(module);
  expect(branch).toBeDefined();
  const seq = ofKind(module, "seqExpr").find((e) => e.result === branch);
  expect(seq).toBeDefined();
  const stmts = seq!.stmts;
  // The receiver is read first and the argument second, each into the slot the
  // tested branch reads.
  expect(stmts).toHaveLength(2);
  expect(JSON.stringify(stmts[0])).toContain('"localId":"%lookupReceiver');
  expect(JSON.stringify(stmts[1])).toContain('"localId":"%lookupKey');
  expect(JSON.stringify(branch!.cond)).toContain('"localId":"%lookupKey');
  expect(JSON.stringify(branch!.cond)).not.toContain('"callee":"key"');
});
