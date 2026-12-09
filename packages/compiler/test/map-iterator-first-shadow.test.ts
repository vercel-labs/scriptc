import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function emitLlvm(source: string, entryName = "main.js"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-map-iterator-first-shadow-"));
  try {
    const entry = join(dir, entryName);
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The diagnostics a program compiles with, and its LLVM when it compiles. */
async function compileProgram(
  source: string,
): Promise<{ ok: boolean; llvm: string | null; diagnostics: { code: string; message: string }[] }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-map-iterator-first-shadow-"));
  try {
    const entry = join(dir, "main.js");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    const diagnostics = (result.ok ? (result.warnings ?? []) : (result.diagnostics ?? [])).map(
      (d) => ({ code: d.code, message: d.message }),
    );
    return {
      ok: result.ok,
      llvm: result.ok ? await readFile(outPath, "utf8") : null,
      diagnostics,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// The fold reads the map's native storage, so it must stay out of the way of
// an own `values` the program installs on the instance: the ordinary call
// routes such a member through the map's checked-dynamic box
// (handle-properties.ts, scr_dyn_handle_props.c), whose dispatch runs the
// own function or getter and propagates what it throws.

test("an own values member keeps the ordinary call instead of folding", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
map.values = () => ({ next: () => ({ value: 42, done: false }) });
console.log(map.values().next().value);
`);
  expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
  expect(llvm).toMatch(/@scr_dyn_invoke_prepared_id\(/);
});

test("a values getter defined on the instance keeps the ordinary call", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.defineProperty(map, "values", {
  get() { throw new Error("values getter"); },
});
try { console.log(map.values().next().value); } catch (error) { console.log(error.message); }
`);
  expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
  expect(llvm).toMatch(/@scr_dyn_invoke_prepared_id\(/);
});

test("an own entries member never folds to the first-value read", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
map.entries = () => ({ next: () => ({ value: ["own", 2], done: false }) });
console.log(JSON.stringify(map.entries().next().value));
`);
  expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
  expect(llvm).toMatch(/@scr_dyn_invoke_prepared_id\(/);
});

test("another own member on the map leaves the first-value fold in place", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
map.label = "kept";
console.log(JSON.stringify(map.values().next().value));
`);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

test("an untouched typed chain still folds", async () => {
  const llvm = await emitLlvm(
    `const map = new Map<string, number>();
map.set("a", 1);
console.log(String(map.values().next().value), String(map.keys().next().value));
`,
    "main.ts",
  );
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

// The program can also replace a member on the class's prototype, where the
// map's own storage says nothing about it: through the prototype object
// (`Object.getPrototypeOf(map).values = …`) or under a key it computes at run
// time. A named write is refused where the program also reads that member
// natively (SC1092, like every write to a built-in member); a computed key
// names no member, so a chain that may run after it is refused at the chain.

test("a values write through the map's prototype is refused, not folded", async () => {
  const { ok, llvm, diagnostics } = await compileProgram(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.getPrototypeOf(map).values = () => ({ next: () => ({ value: 42, done: false }) });
console.log(map.values().next().value);
`);
  expect(ok).toBe(false);
  expect(llvm).toBeNull();
  expect(diagnostics.map((d) => d.code)).toContain("SC1092");
  expect(diagnostics.some((d) => d.message.includes("'Map.prototype.values'"))).toBe(true);
});

test("a keys write through the map's prototype is refused, not folded", async () => {
  const { ok, llvm, diagnostics } = await compileProgram(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.getPrototypeOf(map).keys = () => ({ next: () => ({ value: "own", done: false }) });
console.log(map.keys().next().value);
`);
  expect(ok).toBe(false);
  expect(llvm).toBeNull();
  expect(diagnostics.map((d) => d.code)).toContain("SC1092");
  expect(diagnostics.some((d) => d.message.includes("'Map.prototype.keys'"))).toBe(true);
});

// The write and the chain sit apart in the source, so nothing ties the key to
// `values`: the chain may run after a write that replaced it.
test("a computed-key definition on Map.prototype refuses the folded chain", async () => {
  const { ok, llvm, diagnostics } = await compileProgram(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.defineProperty(Map.prototype, ["val", "ues"].join(""), {
  value: () => ({ next: () => ({ value: 7, done: false }) }),
});
console.log(map.values().next().value);
`);
  expect(ok, JSON.stringify(diagnostics)).toBe(true);
  expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
  expect(diagnostics.map((d) => d.code)).toContain("SC6015");
  expect(
    diagnostics.some((d) => d.message.includes("computed key") && d.message.includes("'values'")),
  ).toBe(true);
});

test("a computed-key definition after the chain leaves the fold in place", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
console.log(JSON.stringify(map.values().next().value));
Object.defineProperty(Map.prototype, ["val", "ues"].join(""), { value: () => 1 });
`);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

// A JSDoc comment names what it mentions: the parser lifts `write` out of
// `@param {write} write` as an identifier that starts inside the comment,
// before the parameter it annotates, so a preorder walk visits the parameter's
// higher start first. The reachability index keeps each name's lowest starts
// rather than trusting visit order, so this mention reaches the chain exactly
// as the plain `write;` naming beside it does, and both folds are refused.
test("a JSDoc mention of the hoisted write function refuses the chain like a naming", async () => {
  const head = `/** @type {Map<string, import("node:tls").SecureContext>} */
const map = new Map();
const key = "values";
`;
  const tail = `function write() { /** @type {any} */ (Map.prototype)[key] = () => {}; }
console.log(String(map.keys().next().value));
`;
  const named = await compileProgram(`${head}write;\n${tail}`);
  const mentioned = await compileProgram(
    `${head}/** @param {write} write */\nfunction helper(write) { return write; }\n${tail}`,
  );
  for (const { ok, llvm, diagnostics } of [named, mentioned]) {
    expect(ok, JSON.stringify(diagnostics)).toBe(true);
    expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
    expect(
      diagnostics.some((d) => d.message.includes("computed key") && d.message.includes("'keys'")),
    ).toBe(true);
  }
});

// The same mention after the chain names the function too late: the chain
// still runs before the only write, so it folds. The mention's start is again
// lower than the parameter the walk visits first, and it is after the chain,
// so neither occurrence the index keeps can reach the chain.
test("a JSDoc mention after the chain leaves the fold in place", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, import("node:tls").SecureContext>} */
const map = new Map();
const key = "values";
console.log(String(map.keys().next().value));
/** @param {write} write */
function helper(write) { return write; }
function write() { /** @type {any} */ (Map.prototype)[key] = () => {}; }
`);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

test("a write of another member on Map.prototype leaves the fold in place", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.getPrototypeOf(map).label = "kept";
console.log(JSON.stringify(map.values().next().value));
`);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

// This write runs after the chain, so SC1092 finds no native read to refuse
// (the chain reads the member the prototype still has) and the fold leaves the
// chain to the ordinary call.
test("a prototype write after the chain keeps the ordinary call", async () => {
  const llvm = await emitLlvm(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
console.log(JSON.stringify(map.values().next().value));
Object.getPrototypeOf(map).values = () => ({ next: () => ({ value: 42, done: false }) });
`);
  expect(llvm).not.toMatch(/@scr_map_iter_start\(/);
  expect(llvm).toMatch(/@scr_dyn_invoke_prepared_id\(/);
});

// A user-declared JSDoc alias (`/** @typedef {Map<string, number>} MyMap */`)
// names itself, not the class it stands for: the write through the value's
// prototype still reaches `Map.prototype.values`, so it is refused like the
// same write on a directly typed map.
test("a typedef-aliased map names Map.prototype for a prototype write", async () => {
  const { ok, llvm, diagnostics } =
    await compileProgram(`/** @typedef {Map<string, number>} MyMap */
/** @type {MyMap} */
const map = new Map();
map.set("a", 1);
Object.getPrototypeOf(map).values = () => ({ next: () => ({ value: 42, done: false }) });
console.log(map.values().next().value);
`);
  expect(ok).toBe(false);
  expect(llvm).toBeNull();
  expect(diagnostics.map((d) => d.code)).toContain("SC1092");
  expect(diagnostics.some((d) => d.message.includes("'Map.prototype.values'"))).toBe(true);
});

test("a typedef-aliased map still folds its values chain", async () => {
  const llvm = await emitLlvm(`/** @typedef {Map<string, number>} MyMap */
/** @type {MyMap} */
const map = new Map();
map.set("a", 1);
console.log(JSON.stringify(map.values().next().value));
`);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});

// A source that copies no member leaves the prototype as it was:
// `Object.assign(Map.prototype, null)` writes nothing, so it is no
// computed-key write and the chain still folds.
test("Object.assign(Map.prototype, null) leaves the fold in place", async () => {
  const { ok, llvm, diagnostics } = await compileProgram(`/** @type {Map<string, number>} */
const map = new Map();
map.set("a", 1);
Object.assign(Map.prototype, null);
console.log(JSON.stringify(map.values().next().value));
`);
  expect(ok, JSON.stringify(diagnostics)).toBe(true);
  expect(diagnostics).toEqual([]);
  expect(llvm).toMatch(/@scr_map_iter_start\(/);
});
