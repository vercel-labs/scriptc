/** Tests linear single-pass staging of untyped fs descriptor dispatch arguments. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/** A readFileSync whose options hold `depth` more readFileSync calls. */
function nested(depth: number): string {
  let options = '"utf8"';
  for (let level = 0; level < depth; level++) options = `id(fs.readFileSync(id(fd), ${options}))`;
  return `const fs = require("fs");
const id = (v) => v;
const fd = 3;
console.log(fs.readFileSync(id(fd), ${options}));
`;
}

/** A writeFileSync whose options record's flag holds `depth` more such calls. */
function nestedWriteOptions(depth: number): string {
  let flag = '"w"';
  for (let level = 0; level < depth; level++)
    flag = `id(fs.writeFileSync(id(fd), "x", { flag: ${flag} }))`;
  return `const fs = require("fs");
const id = (v) => v;
const fd = 3;
fs.writeFileSync(id(fd), "x", { flag: ${flag} });
`;
}

/** Every varDecl initializer in program order, depth first. */
function varDeclInits(node: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const value of node) varDeclInits(value, found);
  } else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record["kind"] === "varDecl") found.push(record["init"]);
    for (const value of Object.values(record)) varDeclInits(value, found);
  }
  return found;
}

function countIntrinsics(node: unknown, name: string): number {
  if (Array.isArray(node)) return node.reduce((n, value) => n + countIntrinsics(value, name), 0);
  if (node === null || typeof node !== "object") return 0;
  const record = node as Record<string, unknown>;
  const own = record["kind"] === "intrinsic" && record["name"] === name ? 1 : 0;
  return own + Object.values(record).reduce((n, value) => n + countIntrinsics(value, name), 0);
}

function libCallArgs(node: unknown, fn: string, found: unknown[][] = []): unknown[][] {
  if (Array.isArray(node)) {
    for (const value of node) libCallArgs(value, fn, found);
  } else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record["kind"] === "libCall" && record["fn"] === fn)
      found.push(record["args"] as unknown[]);
    for (const value of Object.values(record)) libCallArgs(value, fn, found);
  }
  return found;
}

function countLibCalls(node: unknown, fn: string): number {
  if (Array.isArray(node)) return node.reduce((n, value) => n + countLibCalls(value, fn), 0);
  if (node === null || typeof node !== "object") return 0;
  const record = node as Record<string, unknown>;
  const own = record["kind"] === "libCall" && record["fn"] === fn ? 1 : 0;
  return own + Object.values(record).reduce((n, value) => n + countLibCalls(value, fn), 0);
}

async function ir(source: string): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-fs-dispatch-"));
  try {
    const entry = join(dir, "main.cjs");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outPath, outDir: dir, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return JSON.parse(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function descriptorCalls(depth: number): Promise<number> {
  return countLibCalls(await ir(nested(depth)), "fs.readFdDyn");
}

test("nested readFileSync options lower once per call", async () => {
  expect(await descriptorCalls(2)).toBe(3);
  expect(await descriptorCalls(10)).toBe(11);
}, 120_000);

test("a unit options expression keeps its effect and its value", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
const fd = 3;
console.log(fs.readFileSync(id(fd), (console.log("options"), undefined)));
`);
  expect(countLibCalls(module, "fs.readFdDyn")).toBe(1);
  expect(countIntrinsics(module, "console.log")).toBe(2);
}, 120_000);

test("a unit expression keeps every effect, nested ones included", async () => {
  const voidTail = await ir(`const fs = require("fs");
const id = (v) => v;
const fd = 3;
console.log(fs.readFileSync(id(fd), (console.log("one"), void console.log("two"))));
`);
  expect(countIntrinsics(voidTail, "console.log")).toBe(3);
  const nullTail = await ir(`const fs = require("fs");
const id = (v) => v;
const fd = 3;
console.log(fs.readFileSync(id(fd), (console.log("first"), (console.log("second"), null))));
`);
  expect(countIntrinsics(nullTail, "console.log")).toBe(3);
}, 120_000);

test("a void options expression boxes as undefined", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
const fd = 3;
console.log(fs.readFileSync(id(fd), (console.log("first"), console.log("second"))));
`);
  expect(countIntrinsics(module, "console.log")).toBe(3);
  expect(countLibCalls(module, "fs.readFdDyn")).toBe(1);
}, 120_000);

test("a shorthand write option is read before a later initializer runs", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
let flag = "w";
fs.writeFileSync(id("t17-shorthand.bin"), "x", { flag, mode: (flag = "a", 384) });
`);
  const staged = varDeclInits(module).map((init) => JSON.stringify(init));
  const read = staged.findIndex((init) => init.includes("varRef") && init.includes("flag"));
  const mutate = staged.findIndex((init) => init.includes("assign") && init.includes("flag"));
  expect(read).toBeGreaterThanOrEqual(0);
  expect(mutate).toBeGreaterThan(read);
}, 120_000);

test("nested write options records lower linearly", async () => {
  const deep = await ir(nestedWriteOptions(10));
  expect(countLibCalls(deep, "fs.writeFdOptionsDyn")).toBe(11);
  const shallow = await ir(nestedWriteOptions(2));
  expect(countLibCalls(shallow, "fs.writeFdOptionsDyn")).toBe(3);
}, 120_000);

test("a numeric fd call receives the literal options record", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
fs.writeFileSync(id(-1), "x", { flag: (console.log("FLAG"), "w"), mode: 0o600 });
`);
  const calls = libCallArgs(module, "fs.writeFdOptionsDyn");
  expect(calls).toHaveLength(1);
  expect((calls[0]![2] as { kind?: string }).kind).toBe("varRef");
  expect(countIntrinsics(module, "console.log")).toBe(1);
}, 120_000);

test("a path call keeps its literal options lowering", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
fs.writeFileSync(id("t17-opt.bin"), "x", { flag: (console.log("flag"), "w"), mode: 0o600 });
`);
  expect(countLibCalls(module, "fs.writeFileFlagsSync")).toBe(1);
}, 120_000);

test("an untyped append path takes the general options lowering", async () => {
  const module = await ir(`const fs = require("fs");
const id = (v) => v;
fs.appendFileSync(id("t17-opt.bin"), "hi", { encoding: "hex", flag: "a", mode: 0o600 });
`);
  expect(countLibCalls(module, "fs.appendFileOptionsSync")).toBe(1);
  expect(countLibCalls(module, "fs.writeFdOptionsDyn")).toBe(1);
}, 120_000);

test("a URL path keeps the URL lowering, not the descriptor dispatch", async () => {
  const module = await ir(`const fs = require("fs");
const data = () => "x";
fs.writeFileSync(new URL("file:///dev/null"), data());
`);
  expect(countLibCalls(module, "fs.writeFdDyn")).toBe(0);
  expect(countLibCalls(module, "url.fileURLToPathUrl")).toBe(1);
}, 120_000);
