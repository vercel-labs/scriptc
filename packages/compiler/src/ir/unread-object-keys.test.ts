import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../index.js";
import type { IrExpr, IrModule } from "./ir.js";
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
