import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { VOID, type IrExpr, type IrFunction, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import { compile, deserializeModule } from "../../index.js";
import { FunctionCensus } from "./function-census.js";
import { applyHandleProperties } from "./handle-properties.js";
import { ENTRY_NAME, type Lowerer } from "./lowerer.js";

const loc: SrcLoc = { file: "main.ts", start: 0, end: 1 };
const fn = (name: string, body: IrStmt[]): IrFunction => ({
  name,
  body,
  params: [],
  locals: [],
  returnType: VOID,
  loc,
});

/** A child local makes moduleUsesChildProcess true over these functions,
 * the fact that links scr_child.c. */
const withChild = (f: IrFunction): IrFunction => ({
  ...f,
  locals: [{ id: "%child", name: "child", type: { kind: "child" }, mutable: false }],
});

test("renames a libCall the IR reaches from several statements once", () => {
  const call: IrExpr = { kind: "libCall", fn: "dyn.defineProperty", args: [], type: VOID, loc };
  const use: IrStmt = { kind: "exprStmt", expr: call, loc };
  const functions = [withChild(fn(ENTRY_NAME, [use, use])), fn("helper", [use])];
  applyHandleProperties(
    {
      writesOntoChildren: true,
      handleAdditions: { grants: new Map(), any: false },
      handleDeletes: false,
      childAdditions: { written: new Set(), everyName: false, any: true },
    } as unknown as Lowerer,
    functions,
    new FunctionCensus(),
  );
  expect(call).toMatchObject({ kind: "libCall", fn: "child.propsDefine" });
  expect(functions[0]!.body[0]).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 1 }] },
  });
});

test("a child write in a module without the child fact installs no wrapper", () => {
  const functions = [fn(ENTRY_NAME, [])];
  applyHandleProperties(
    {
      writesOntoChildren: true,
      handleAdditions: { grants: new Map(), any: false },
      handleDeletes: false,
      childAdditions: { written: new Set(), everyName: false, any: true },
    } as unknown as Lowerer,
    functions,
    new FunctionCensus(),
  );
  // The write is dead: the module cannot box a child, so nothing installs.
  expect(functions[0]!.body).toEqual([]);
});

/** The IR module of a one-file program. */
async function compileIr(source: string, extension: "js" | "ts") {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-handle-properties-"));
  try {
    const entry = join(dir, `main.${extension}`);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function installOf(mod: Awaited<ReturnType<typeof compileIr>>): unknown {
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  return main!.body[0];
}

test("a JavaScript expando write installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const m = new Map();
m.x = 1;
console.log(m.size);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("the same program as TypeScript links no table", async () => {
  const mod = await compileIr(
    `const m = new Map<number, number>();
console.log(m.size);
`,
    "ts",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a TypeScript program that uses fetch installs the handle property table", async () => {
  // A fetch value is checked-dynamic in both tiers, so the write names no
  // handle class and the census cannot see it: the fetch fact installs the
  // table a typed server needs for `req.context = {}`.
  const mod = await compileIr(
    `const req = new Request("http://example.com/");
(req as any).context = { lane: "app" };
console.log(typeof (req as any).context);
`,
    "ts",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a JavaScript program that only writes a declared member links no table", async () => {
  const mod = await compileIr(
    `"use strict";
const re = /a/g;
re.lastIndex = 0;
console.log(re.test("a"));
`,
    "js",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a JavaScript program that only deletes a handle's key installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const d = new Date(0);
console.log(delete d.absent);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a parenthesized delete of a handle's key installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const re = /a/g;
delete (re.lastIndex);
console.log("deleted");
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a delete through globalThis's Reflect installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const d = new Date(0);
console.log(globalThis.Reflect.deleteProperty(d, "absent"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a delete through a const alias of Reflect installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const R = Reflect;
const d = new Date(0);
console.log(R.deleteProperty(d, "absent"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a reassigned let alias of Reflect links no table", async () => {
  const mod = await compileIr(
    `"use strict";
let R = Reflect;
R = { deleteProperty: (target, key) => "local" };
console.log(R.deleteProperty(new Date(0), "getTime"));
`,
    "js",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a delete through a deep const alias chain of Reflect installs the handle property table", async () => {
  const aliases = ["const R1 = Reflect;"]
    .concat(Array.from({ length: 11 }, (_, i) => `const R${i + 2} = R${i + 1};`))
    .join("\n");
  const mod = await compileIr(
    `"use strict";
${aliases}
const d = new Date(0);
console.log(R12.deleteProperty(d, "absent"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a delete through a string-literal element of Reflect installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const d = new Date(0);
console.log(Reflect["deleteProperty"](d, "absent"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a delete through a local object named Reflect links no table", async () => {
  const mod = await compileIr(
    `"use strict";
function local() {
  const Reflect = { deleteProperty: () => "local" };
  return Reflect.deleteProperty();
}
console.log(local());
`,
    "js",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a program that deletes no handle's key links no table", async () => {
  const mod = await compileIr(
    `const record: Record<string, number> = { key: 1 };
console.log(delete record.key);
`,
    "ts",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a JavaScript program that only reads a Map member links no table", async () => {
  const mod = await compileIr(
    `"use strict";
console.log(new Map().size);
`,
    "js",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

test("a JavaScript file that only mentions child_process in text requests no child wrapper", async () => {
  // A comment mentioning child_process makes the census walk the file, but
  // nothing writes onto a child, so the program asks for no child wrapper:
  // the install must not ask scr_child.c's ops of a binary that never links
  // them.
  const mod = await compileIr(
    `"use strict";
// child_process and defineProperty are words here, not calls.
const m = new Map();
m.x = 1;
console.log(m.size);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a program that spawns a child still requests the child wrapper", async () => {
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const child = spawn(process.execPath, ["-e", ""]);
Reflect.defineProperty(child, "label", { value: 1, configurable: true });
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 1 }] },
  });
});

test("an untyped define in a module without the child fact requests no child wrapper", async () => {
  // The census counts the definition, but this module cannot box a child:
  // the table it installs serves the Map write only.
  const mod = await compileIr(
    `"use strict";
// child_process is a word here, not a call.
function tag(value) {
  Reflect.defineProperty(value, "label", { value: 1, configurable: true });
}
const m = new Map();
m.x = 1;
console.log(typeof tag, m.size);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a define through an untyped parameter still requests the child wrapper", async () => {
  // `tag`'s parameter is untyped, so the checker resolves no type for the
  // definition's target. A child is the value the call site passes, and a
  // definition routed without the child's table is refused at runtime.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
function tag(child) {
  Reflect.defineProperty(child, "label", { value: 1, configurable: true });
}
const child = spawn(process.execPath, ["-e", ""]);
tag(child);
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 1 }] },
  });
});

test("a define through an aliased defineProperty requests the child wrapper", async () => {
  // The call's callee is a function value, not `Object.defineProperty`, so
  // the walk reaches the definition only by resolving the alias. Without the
  // child's table the runtime refuses the member.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const define = Object.defineProperty;
const child = spawn(process.execPath, ["-e", ""]);
define(child, "label", { value: 1, configurable: true });
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 1 }] },
  });
});

test("a two-argument call to a plain helper requests no child wrapper", async () => {
  // Any function value called with two arguments would be a definition if
  // the alias resolution stopped at the value; it resolves to the initializer
  // and finds a function, not a define.
  const mod = await compileIr(
    `"use strict";
// child_process is a word here, not a call.
function copy(target, value) {
  return target;
}
const m = new Map();
m.x = copy(m, 1);
console.log(m.size);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a child-free program that writes on an unreachable local Map subclass compiles", async () => {
  // No JavaScript file names child_process, so the census never walks: a write
  // target in a dead function must not be mapped. Mapping it is a local-class
  // refusal, and the census owns no statement that could report it.
  const mod = await compileIr(
    `"use strict";
function never() {
  class M extends Map {}
  M.added = 1;
  return typeof M;
}
console.log("ok", typeof never);
`,
    "js",
  );
  expect(installOf(mod)).not.toMatchObject({
    expr: { fn: "handle.propsInstall" },
  });
});

/** How many checked-dynamic invocations of `method` the IR holds. A typed
 * child call that reaches the member a definition installed lowers to one of
 * these; a call left native does not. */
function dynInvokes(value: unknown, method: string): number {
  let count = 0;
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    const record = node as Record<string, unknown>;
    if (record.kind === "dynInvoke" && record.method === method) count += 1;
    for (const child of Object.values(record)) visit(child);
  };
  visit(value);
  return count;
}

test("a typed child call reaches a member defined through an aliased defineProperty", async () => {
  // The aliased definition names its member in the second argument. Without
  // reading that name the call below lowers to the child's native method, so
  // the replacement never runs.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const define = Object.defineProperty;
const child = spawn(process.execPath, ["-e", ""]);
define(child, "kill", { value: () => "replaced", configurable: true });
console.log(child.kill());
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(dynInvokes(mod, "kill")).toBe(1);
});

test("a typed child call reaches a member named by an aliased defineProperties", async () => {
  // defineProperties names its members as the keys of the descriptor object.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const define = Object.defineProperties;
const child = spawn(process.execPath, ["-e", ""]);
define(child, { kill: { value: () => "replaced", configurable: true } });
console.log(child.kill());
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(dynInvokes(mod, "kill")).toBe(1);
});

test("a typed child call reaches a member an untyped target defines", async () => {
  // The definition's target is an untyped parameter, so the checker resolves
  // no child for it; the name it defines still reaches a typed call.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
function replace(child) {
  Object.defineProperty(child, "kill", { value: () => "replaced", configurable: true });
}
const child = spawn(process.execPath, ["-e", ""]);
replace(child);
console.log(child.kill());
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(dynInvokes(mod, "kill")).toBe(1);
});

test("a typed child call reaches a member an aliased definition names with a variable", async () => {
  // The key is a variable, not a literal, so it may name any member: the
  // typed call below must still go through the child's box rather than keep
  // the native lowering.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const define = Object.defineProperty;
const key = "kill";
const child = spawn(process.execPath, ["-e", ""]);
define(child, key, { value: () => "replaced", configurable: true });
console.log(child.kill());
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(dynInvokes(mod, "kill")).toBe(1);
});

test("a child call of a member no definition names stays native", async () => {
  // The program defines `label`; `kill` is untouched, so its typed call keeps
  // the native lowering.
  const mod = await compileIr(
    `"use strict";
const { spawn } = require("child_process");
const define = Object.defineProperty;
const child = spawn(process.execPath, ["-e", ""]);
define(child, "label", { value: 1, configurable: true });
console.log(child.kill());
child.on("close", () => console.log("close"));
`,
    "js",
  );
  expect(dynInvokes(mod, "kill")).toBe(0);
});

/** The IR libCalls of the given name a module's functions hold. */
function libCalls(value: unknown, name: string): number {
  let count = 0;
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    const record = node as Record<string, unknown>;
    if (record.kind === "libCall" && record.fn === name) count += 1;
    for (const child of Object.values(record)) visit(child);
  };
  visit(value);
  return count;
}

test("a typed Response body read keeps the native body read", async () => {
  const mod = await compileIr(
    `async function main(): Promise<void> {
  const res = new Response('{"a":1}');
  console.log(JSON.stringify(await res.json()), res.bodyUsed);
}
main();
`,
    "ts",
  );
  expect(libCalls(mod, "fetch.responseJson")).toBe(1);
});

test("a Response body read the program shadows dispatches through the handle table", async () => {
  // `res.json = fn` adds an own property at run time, which Node answers at
  // the call: the native body read would answer the prototype method and
  // consume the body instead.
  const mod = await compileIr(
    `async function main(): Promise<void> {
  const res = new Response('{"a":1}');
  (res as any).json = async () => ({ own: true });
  console.log(JSON.stringify(await res.json()), res.bodyUsed);
}
main();
`,
    "ts",
  );
  expect(libCalls(mod, "fetch.responseJson")).toBe(0);
  expect(dynInvokes(mod, "json")).toBe(1);
});

test("a Response body read of a member no write names stays native", async () => {
  // The program adds `context`; `json` is untouched, so its call keeps the
  // native body read.
  const mod = await compileIr(
    `async function main(): Promise<void> {
  const res = new Response('{"a":1}');
  (res as any).context = { lane: "app" };
  console.log(JSON.stringify(await res.json()), res.bodyUsed);
}
main();
`,
    "ts",
  );
  expect(libCalls(mod, "fetch.responseJson")).toBe(1);
});

test("a definition that names the body member dispatches the call dynamically", async () => {
  const mod = await compileIr(
    `async function main(): Promise<void> {
  const res = new Response("body");
  Object.defineProperty(res, "text", { value: () => "own", configurable: true });
  console.log(await res.text(), res.bodyUsed);
}
main();
`,
    "ts",
  );
  expect(libCalls(mod, "fetch.responseText")).toBe(0);
  expect(dynInvokes(mod, "text")).toBe(1);
});

test("a computed write answers every body read dynamically", async () => {
  // A key the walk cannot read can name any member.
  const mod = await compileIr(
    `async function main(): Promise<void> {
  const res = new Response("body");
  const key = "text";
  (res as any)[key] = () => "own";
  console.log(await res.clone().text(), res.bodyUsed);
}
main();
`,
    "ts",
  );
  expect(libCalls(mod, "fetch.responseText")).toBe(0);
});

test("a write through an untyped parameter installs the handle property table", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
function setTag(h: any): void {
  h.tag = 1;
}
setTag(crypto.createECDH("prime256v1"));
`,
    "ts",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a read through an untyped parameter installs nothing", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
function readTag(h: any): unknown {
  return h.tag;
}
console.log(readTag(crypto.createECDH("prime256v1")));
`,
    "ts",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("a delete of a DiffieHellman's seeded own property installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
delete dh.verifyError;
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a reflective delete of a handle an untyped helper receives installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
function drop(target, key) {
  return Reflect.deleteProperty(target, key);
}
console.log(drop(crypto.getDiffieHellman("modp5"), "verifyError"));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("an own-name walk of a handle an untyped helper receives installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
function names(target) {
  return Object.keys(target);
}
console.log(names(crypto.createDiffieHellman(512)));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("an own-name walk reached through a function value installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const names = Object.keys;
console.log(names(crypto.getDiffieHellman("modp5")));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a program that builds no crypto handle installs nothing for a reflective delete", async () => {
  const mod = await compileIr(
    `"use strict";
function drop(target, key) {
  return Reflect.deleteProperty(target, key);
}
console.log(drop({ a: 1 }, "a"), Object.keys({ b: 2 }).length);
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("a program that only hashes installs nothing for a write through an untyped parameter", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
function setTag(h: any): void {
  h.tag = 1;
}
const map = new Map<string, number>();
setTag(map);
setTag(crypto.createHash("sha1"));
console.log(map.size);
`,
    "ts",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("a Reflect.ownKeys read of a typed crypto handle installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const group = crypto.getDiffieHellman("modp5");
console.log(Reflect.ownKeys(group).join(","));
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("an own-name walk of a plain object installs nothing in a program that builds a crypto handle", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
console.log(Object.keys({ a: 1 }).length, dh.verifyError);
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("a Reflect.ownKeys read of a plain object installs nothing in a program that builds a crypto handle", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
console.log(Reflect.ownKeys({ a: 1 }).join(","), dh.verifyError);
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("an own-name walk of a typed crypto handle installs the handle property table", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
const ecdh = crypto.createECDH("prime256v1");
console.log(Object.keys(ecdh).length);
`,
    "ts",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("an own-name walk of a union of crypto handle classes installs the handle property table", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
const dh = crypto.createDiffieHellman(512);
const group = crypto.getDiffieHellman("modp5");
function keys(value: typeof dh | typeof group): number {
  return Reflect.ownKeys(value).length + Object.getOwnPropertyNames(value).length;
}
console.log(keys(dh), keys(group));
`,
    "ts",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a member write on a union of crypto handle classes installs the handle property table", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
const dh = crypto.createDiffieHellman(512);
const ecdh = crypto.createECDH("prime256v1");
function rebind(value: typeof dh | typeof ecdh): void {
  value.generateKeys = value.generateKeys;
}
rebind(dh);
rebind(ecdh);
console.log(dh.getPrime().length, ecdh.getPublicKey().length);
`,
    "ts",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("an own-name walk of a union outside the crypto classes installs nothing", async () => {
  const mod = await compileIr(
    `import * as crypto from "node:crypto";
const dh = crypto.createDiffieHellman(512);
function keys(value: Map<string, number> | Set<number>): number {
  return Reflect.ownKeys(value).length;
}
console.log(keys(new Map()), keys(new Set()), dh.getPrime().length);
`,
    "ts",
  );
  expect(installOf(mod)).not.toMatchObject({ expr: { fn: "handle.propsInstall" } });
});

test("a bracket-spelled own-name walk of a typed crypto handle installs the handle property table", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
console.log(Reflect["ownKeys"](dh).length, Object["getOwnPropertyNames"](dh).length);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a bracket-spelled definition on a typed crypto handle grants the member it names", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
Reflect["defineProperty"](dh, "getPublicKey", { value: () => 1 });
console.log(dh.getPublicKey());
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body[0]).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsGrant", args: [{ kind: "strLit" }] },
  });
  expect(JSON.stringify(main!.body[0])).toContain("DiffieHellman:getPublicKey");
});

test("a definition through an untyped helper installs the table in a program that builds a crypto handle", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
function put(h) {
  return Object.defineProperty(h, "note", { value: 7 });
}
const dh = crypto.createDiffieHellman(512);
put(dh);
console.log(dh.note, dh.verifyError);
`,
    "js",
  );
  expect(installOf(mod)).toMatchObject({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "handle.propsInstall", args: [{ kind: "numLit", value: 0 }] },
  });
});

test("a definition through an untyped helper installs nothing in a program that builds no crypto handle", async () => {
  const mod = await compileIr(
    `"use strict";
function put(h) {
  return Object.defineProperty(h, "note", { value: 7 });
}
const o = {};
put(o);
console.log(o.note);
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});

test("an own-name walk of a Map installs nothing in a program that builds a crypto handle", async () => {
  const mod = await compileIr(
    `"use strict";
const crypto = require("node:crypto");
const dh = crypto.createDiffieHellman(512);
const map = new Map([["a", 1]]);
console.log(Reflect.ownKeys(map).length, Object.getOwnPropertyNames(map).length, dh.verifyError);
`,
    "js",
  );
  const main = mod.functions.find((f) => f.name === ENTRY_NAME);
  expect(main, "%main").toBeDefined();
  expect(main!.body.some((stmt) => JSON.stringify(stmt).includes('"handle.propsInstall"'))).toBe(
    false,
  );
});
