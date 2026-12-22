import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { compile, deserializeModule } from "../index.js";
import {
  DYN,
  F64,
  STRING,
  type IrClassDef,
  type IrExpr,
  type IrModule,
  type IrStmt,
} from "./ir.js";
import { everyStmtList } from "./traverse.js";
import { dropUnreadObjectKeys } from "./unread-object-keys.js";
import { validateModule } from "./validate.js";

/** A namespace object of codecs in its own module, the shape generated
 * protobuf code exports. */
const CODEC = `export const proto = {
  Message0: { encode(value) { return new Uint8Array([value.id & 255, 0]) }, decode(data) { return { id: data[0], kind: 0 } } },
  Message1: { encode(value) { return new Uint8Array([value.id & 255, 1]) }, decode(data) { return { id: data[0], kind: 1 } } },
  Message2: { encode(value) { return new Uint8Array([value.id & 255, 2]) }, decode(data) { return { id: data[0], kind: 2 } } },
  version: 3,
}
`;

async function lower(main: string, codec = CODEC): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-unread-object-keys-"));
  try {
    const entry = join(dir, "main.mjs");
    const outPath = join(dir, "main.ir.json");
    await writeFile(join(dir, "codec.mjs"), codec);
    await writeFile(entry, main);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The keys of the object literal stored into the `proto` global. */
function protoKeys(mod: IrModule): string[] {
  const id = mod.globals?.find((g) => g.name === "proto")?.id;
  let keys: string[] | null = null;
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        if (stmt.kind === "assign" && stmt.localId === id && stmt.value.kind === "dynObjLit")
          keys = (stmt.value.fields ?? []).map((f) => (f.key as IrExpr & { kind: "strLit" }).value);
        return true;
      },
      expr: () => true,
    });
  if (keys === null) throw new Error("no store of proto");
  return keys;
}

/** The functions the closures of the `proto` literal make. */
function closureNames(mod: IrModule): string[] {
  const names: string[] = [];
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (expr) => {
        if (expr.kind === "closure" && /_(en|de)code$/.test(expr.fnName)) names.push(expr.fnName);
        return true;
      },
    });
  return names.sort();
}

test("a namespace object read only by constant keys keeps only those keys", async () => {
  const mod = await lower(`import { proto } from './codec.mjs'
console.log(proto.Message0.decode(proto.Message0.encode({ id: 42 })).id, proto.version)
`);
  expect(protoKeys(mod)).toEqual(["Message0", "Message1", "Message2", "version"]);
  const pruned = dropUnreadObjectKeys(mod);
  expect(protoKeys(pruned)).toEqual(["Message0", "version"]);
  expect(validateModule(pruned)).toEqual([]);
  // The methods of the dropped entries leave the module; Message0's stay.
  const methods = (m: IrModule) =>
    m.functions
      .filter((f) => /_(en|de)code$/.test(f.name))
      .map((f) => f.name)
      .sort();
  expect(methods(mod)).toHaveLength(6);
  expect(methods(pruned)).toEqual(closureNames(pruned));
  expect(methods(pruned)).toHaveLength(2);
});

test("an object that escapes keeps every key", async () => {
  for (const main of [
    // Enumeration sees every key.
    `import { proto } from './codec.mjs'\nconsole.log(Object.keys(proto).length, proto.Message0.decode([1]).id)\n`,
    // A method call hands the object to the method as \`this\`.
    `import { proto } from './codec.mjs'\nconsole.log(proto.Message0.decode([1]).id, proto.hasOwnProperty('Message1'))\n`,
    // The object itself is a value.
    `import { proto } from './codec.mjs'\nconst p = proto\nconsole.log(p.Message0.decode([1]).id)\n`,
    // A computed read can name any key.
    `import { proto } from './codec.mjs'\nconst k = process.argv.length > 99 ? 'Message1' : 'Message0'\nconsole.log(proto[k].decode([1]).id)\n`,
  ]) {
    const mod = await lower(main);
    expect(protoKeys(dropUnreadObjectKeys(mod))).toEqual(protoKeys(mod));
  }
});

test("a read of a key the literal does not own keeps every key", async () => {
  // The read reaches Object.prototype, whose accessors would see the object.
  const mod = await lower(`import { proto } from './codec.mjs'
console.log(proto.Message0.decode([1]).id, proto.missing)
`);
  expect(protoKeys(dropUnreadObjectKeys(mod))).toEqual(protoKeys(mod));
});

test("an entry whose value runs code keeps every key", async () => {
  const mod = await lower(
    `import { proto } from './codec.mjs'\nconsole.log(proto.Message0)\n`,
    `let n = 0\nexport const proto = { Message0: 1, Message1: ++n }\n`,
  );
  expect(protoKeys(dropUnreadObjectKeys(mod))).toEqual(["Message0", "Message1"]);
});

const loc = { file: "scale.ts", start: 0, end: 0 };
const source = { loc, scope: loc };

/** The function namespaces are stored in: one store and one constant-key read
 * per namespace object, four keys each, so a rewrite drops three. */
const NS_KEYS = ["k0", "k1", "k2", "k3"];

const str = (value: string): IrExpr => ({ loc, kind: "strLit", value, type: STRING });
const ref = (localId: string): IrExpr => ({ loc, kind: "varRef", localId, type: DYN });

/** A module of `globals` namespace objects and `classes` classes, whose
 * dynamic module constants the class metadata (`symbolFields`) and the
 * contract table (`int32Locals`) name for `named` of them. The metadata and
 * the table count the reads this pass makes of them. */
function scalingModule(
  globals: number,
  counts: { metadata: number; contracts: number },
  {
    classes = 8,
    named = 0,
    contracts = 32,
    contractEntries,
    globalName = (i: number) => `ns${i}`,
  }: {
    classes?: number;
    named?: number;
    contracts?: number;
    contractEntries?: string[];
    globalName?: (index: number) => string;
  } = {},
): IrModule {
  const body: IrStmt[] = [];
  const globalList: IrModule["globals"] = [];
  for (let i = 0; i < globals; i++) {
    const id = `%g.m.${globalName(i)}`;
    globalList.push({ id, name: globalName(i), type: DYN, mutable: false, source });
    body.push({
      loc,
      kind: "assign",
      localId: id,
      value: {
        loc,
        kind: "dynObjLit",
        type: DYN,
        fields: NS_KEYS.map((key) => ({
          key: str(key),
          value: { loc, kind: "numLit", value: i, type: F64 },
        })),
      },
    });
    body.push({
      loc,
      kind: "exprStmt",
      expr: { loc, kind: "dynKeyGet", value: ref(id), key: str("k0"), type: DYN },
    });
  }
  const classList: IrClassDef[] = [];
  for (let i = 0; i < classes; i++) {
    const symbolFields = [
      { field: `sym${i}`, globalId: i < named ? `%g.m.ns${i}` : `%g.m.sym${i}` },
    ];
    const cls: IrClassDef = { name: `%C${i}`, fields: [], loc };
    Object.defineProperty(cls, "symbolFields", {
      enumerable: true,
      get() {
        counts.metadata++;
        return symbolFields;
      },
    });
    classList.push(cls);
  }
  const entries = contractEntries ?? Array.from({ length: contracts }, (_, i) => `%m.f\0%l.i${i}`);
  return {
    irVersion: 17,
    sourceFile: "scale.ts",
    entry: "%main",
    functions: [{ loc, name: "%main", params: [], locals: [], returnType: DYN, body }],
    globals: globalList,
    classes: classList,
    records: [],
    unions: [],
    contracts: {
      int32Locals: new Proxy(entries, {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/.test(key)) counts.contracts++;
          return Reflect.get(target, key, receiver);
        },
      }),
    },
  };
}

/** The keys the `dynObjLit` stores of `mod` keep. */
function storedKeys(mod: IrModule): number {
  let keys = 0;
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        const value =
          stmt.kind === "assign" ? stmt.value : stmt.kind === "varDecl" ? stmt.init : null;
        if (value?.kind === "dynObjLit") keys += (value.fields ?? []).length;
        return true;
      },
      expr: () => true,
    });
  return keys;
}

test("the class metadata and contract table are scanned once, not per namespace object", () => {
  const run = (globals: number) => {
    const counts = { metadata: 0, contracts: 0 };
    const mod = scalingModule(globals, counts);
    const out = dropUnreadObjectKeys(mod);
    return { ...counts, kept: storedKeys(out) };
  };
  const small = run(200);
  const large = run(800);
  // Four times the namespace objects read the same metadata, once each.
  expect(large.metadata).toBe(small.metadata);
  expect(large.contracts).toBe(small.contracts);
  expect(large.metadata).toBe(8);
  expect(large.contracts).toBe(32);
  // The scan still decides the outcome: every object keeps only the key read.
  expect(large.kept).toBe(800);
});

test("a global the class metadata names keeps every key", () => {
  const counts = { metadata: 0, contracts: 0 };
  const mod = scalingModule(40, counts, { classes: 8, named: 1 });
  // The first object is a class's symbol-field key: 4 keys, not 1.
  expect(storedKeys(dropUnreadObjectKeys(mod))).toBe(39 + NS_KEYS.length);
});

test("a contract entry that names a global after a NUL keeps every key", () => {
  // The table holds `\0${globalId}` for a module global and
  // `${function}\0${localId}` for a local.
  const counts = { metadata: 0, contracts: 0 };
  const mod = scalingModule(4, counts, { contractEntries: ["%m.f\0%g.m.ns2"] });
  expect(storedKeys(dropUnreadObjectKeys(mod))).toBe(3 + NS_KEYS.length);
});

test("a contract entry that extends a global's id keeps its keys too", () => {
  // ns10's entry contains ns1's id after its NUL, which the check has always
  // read as naming ns1; a rewrite it blocks is a rewrite it kept before.
  const counts = { metadata: 0, contracts: 0 };
  const mod = scalingModule(12, counts, { contractEntries: ["%m.f\0%g.m.ns10"] });
  expect(storedKeys(dropUnreadObjectKeys(mod))).toBe(10 + 2 * NS_KEYS.length);
});

test("the NUL scan reads each contract character once, however long the entry", () => {
  // A contract entry whose tail is a 2,000-character global id, then two
  // characters no candidate continues.
  const name = "a".repeat(2000);
  const entry = `%m.f\0%g.m.${name}${"bb"}`;
  const counts = { metadata: 0, contracts: 0 };
  const mod = scalingModule(1, counts, { globalName: () => name, contractEntries: [entry] });
  const charCodeAt = vi.spyOn(String.prototype, "charCodeAt");
  const slice = vi.spyOn(String.prototype, "slice");
  let kept: number;
  let walked: number;
  let copied: number;
  try {
    kept = storedKeys(dropUnreadObjectKeys(mod));
    // mockRestore clears the recorded calls, so read them here.
    walked = charCodeAt.mock.calls.length;
    copied = slice.mock.calls.reduce((chars, call) => {
      const [start, end] = call;
      return chars + (typeof end === "number" ? Math.max(0, end - (start ?? 0)) : 0);
    }, 0);
  } finally {
    charCodeAt.mockRestore();
    slice.mockRestore();
  }
  // The entry names the global, so the pass keeps all four of its keys.
  expect(kept).toBe(NS_KEYS.length);
  // The scan reads the id once to build its trie and walks the entry's
  // characters once, stopping where no candidate continues. Enumerating the
  // entry's prefixes instead copies the sum of their lengths, about two
  // million characters for this id.
  expect(walked + copied).toBeLessThanOrEqual(2 * entry.length);
});
