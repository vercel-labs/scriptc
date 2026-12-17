/** Tests that untyped fs descriptor dispatch stages each argument once. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

type Rec = Record<string, unknown>;
const matches = (r: Rec, kind: string, name?: string) =>
  r["kind"] === kind && (name === undefined || (r["fn"] ?? r["name"]) === name);

function find(node: unknown, kind: string, name?: string, found: Rec[] = []): Rec[] {
  if (Array.isArray(node)) {
    for (const value of node) find(value, kind, name, found);
  } else if (node !== null && typeof node === "object") {
    const record = node as Rec;
    if (matches(record, kind, name)) found.push(record);
    for (const value of Object.values(record)) find(value, kind, name, found);
  }
  return found;
}

const calls = (ir: unknown, fn: string) => find(ir, "libCall", fn);
const logs = (ir: unknown) => find(ir, "intrinsic", "console.log").length;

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

const prelude = 'const fs = require("fs");\nconst id = (v) => v;\nconst fd = 3;\n';

function nestedRead(depth: number): string {
  let options = '"utf8"';
  for (let level = 0; level < depth; level++) options = `id(fs.readFileSync(id(fd), ${options}))`;
  return `${prelude}console.log(fs.readFileSync(id(fd), ${options}));\n`;
}

function nestedWrite(depth: number): string {
  let flag = '"w"';
  for (let level = 0; level < depth; level++)
    flag = `id(fs.writeFileSync(id(fd), "x", { flag: ${flag} }))`;
  return `${prelude}fs.writeFileSync(id(fd), "x", { flag: ${flag} });\n`;
}

test("nested options lower one call each, depth 10 included", async () => {
  expect(calls(await ir(nestedRead(10)), "fs.readFdDyn")).toHaveLength(11);
  expect(calls(await ir(nestedWrite(10)), "fs.writeFdOptionsDyn")).toHaveLength(11);
}, 120_000);

test("a unit options expression keeps every effect and stages once", async () => {
  const module =
    await ir(`${prelude}console.log(fs.readFileSync(id(fd), (console.log("a"), undefined)));
console.log(fs.readFileSync(id(fd), (console.log("b"), void console.log("c"))));
console.log(fs.readFileSync(id(fd), (console.log("d"), (console.log("e"), null))));
console.log(fs.readFileSync(id(fd), (console.log("f"), console.log("g"))));
`);
  expect(calls(module, "fs.readFdDyn")).toHaveLength(4);
  expect(logs(module)).toBe(11);
}, 120_000);

test("a shorthand write option is read before a later initializer runs", async () => {
  const module = await ir(`${prelude}let flag = "w";
fs.writeFileSync(id("t17-shorthand.bin"), "x", { flag, mode: (flag = "a", 384) });
`);
  const staged = find(module, "varDecl").map((r) => JSON.stringify(r["init"]));
  const read = staged.findIndex((init) => init.includes("varRef") && init.includes("flag"));
  expect(read).toBeGreaterThanOrEqual(0);
  expect(
    staged.findIndex((init) => init.includes("assign") && init.includes("flag")),
  ).toBeGreaterThan(read);
}, 120_000);

test("a literal options record lowers once, for a descriptor and a path", async () => {
  const module =
    await ir(`${prelude}fs.writeFileSync("t17-opt.bin", "x", { flag: (console.log("p"), "w") });
fs.writeFileSync(id(-1), "x", { flag: (console.log("d"), "w"), mode: 0o600 });
`);
  const [descriptor] = calls(module, "fs.writeFdOptionsDyn");
  const stagedArg = (descriptor!["args"] as Rec[])[2]!;
  expect(stagedArg["kind"]).toBe("dynFrom");
  expect((stagedArg["value"] as Rec)["kind"]).toBe("varRef");
  expect(logs(module)).toBe(2);
  expect(calls(module, "fs.writeFileFlagsSync")).toHaveLength(2);
}, 120_000);

test("an untyped append path takes the general options lowering", async () => {
  const module = await ir(
    `${prelude}fs.appendFileSync(id("t17-opt.bin"), "hi", { encoding: "hex", flag: "a" });\n`,
  );
  expect(calls(module, "fs.appendFileOptionsSync")).toHaveLength(1);
  expect(calls(module, "fs.writeFdOptionsDyn")).toHaveLength(1);
}, 120_000);

test("a URL path keeps the URL lowering, not the descriptor dispatch", async () => {
  const module = await ir(`${prelude}fs.writeFileSync(new URL("file:///dev/null"), "x");\n`);
  expect(calls(module, "fs.writeFdDyn")).toHaveLength(0);
  expect(calls(module, "url.fileURLToPathUrl")).toHaveLength(1);
}, 120_000);
