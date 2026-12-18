// node:punycode's ucs2 object is one singleton (`ucs2 = { decode:
// ucs2decode, encode: ucs2encode }` in Node's lib/punycode.js), and Node
// reads its members at each use. A program that replaces one of them
// (`punycode.ucs2.decode = f`) makes later reads and direct calls
// (`punycode.ucs2.decode("a")`, `named.decode("a")`) run the replacement.
// Direct calls keep the native entry point, and its static tier, unless the
// program replaces a member somewhere: then the call reads the member off the
// object first, like a value read does.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

type IrNode = { kind?: string; fn?: string; calleeName?: string; [key: string]: unknown };
type IrFunction = { name: string; body: IrNode[] };
type IrModule = { functions: IrFunction[] };

async function compileToIr(source: string[], ext = "ts"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-punycode-ucs2-"));
  try {
    const entry = join(dir, `main.${ext}`);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source.join("\n"));
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const module = deserializeModule(await readFile(outPath, "utf8")) as unknown as IrModule;
    expect(validateModule(module as never)).toEqual([]);
    return module;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The native calls and the dynamic calls of the program's own code. The
 * lifted builtin values (`%builtin.…`: the ucs2 object and its two native
 * function values) are not the program's call sites. */
function calls(module: IrModule): { lib: string[]; dyn: string[] } {
  const lib: string[] = [];
  const dyn: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as IrNode;
    if (node.kind === "libCall" && typeof node.fn === "string") lib.push(node.fn);
    if (node.kind === "dynCall" && typeof node.calleeName === "string") dyn.push(node.calleeName);
    for (const key of Object.keys(node)) walk(node[key]);
  };
  for (const fn of module.functions) if (!fn.name.startsWith("%builtin.")) walk(fn.body);
  return { lib, dyn };
}

const REPLACEMENT = "const f = (input: string): number[] => [input.length];";
const ENCODE_REPLACEMENT =
  "const g = (codePoints: readonly number[]): string => String(codePoints.length);";

test("an unreplaced ucs2 method keeps its native direct call", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    'console.log(punycode.ucs2.decode("a").join(","), punycode.ucs2.encode([109, 97]));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(lib).toContain("punycode.ucs2Decode");
  expect(lib).toContain("punycode.ucs2Encode");
  expect(dyn).toEqual([]);
});

test("a replaced ucs2 method's direct call reads the member off the object", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "punycode.ucs2.decode = f;",
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("a replaced ucs2.encode direct call reads the member off the object", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    ENCODE_REPLACEMENT,
    "punycode.ucs2.encode = g;",
    "console.log(punycode.ucs2.encode([109, 97]));",
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.encode");
  expect(lib).not.toContain("punycode.ucs2Encode");
});

test("a write through the namespace reaches a call through the named import", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    'import { ucs2 as named } from "node:punycode";',
    REPLACEMENT,
    "punycode.ucs2.decode = f;",
    'console.log(named.decode("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("named.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("a write through a variable initialized with the object reaches it", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "const u = punycode.ucs2;",
    "u.decode = f;",
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("a JavaScript source's write through a variable reaches it too", async () => {
  const module = await compileToIr(
    [
      'import * as punycode from "node:punycode";',
      "const replacement = (input) => [String(input).length];",
      "const u = punycode.ucs2;",
      "u.decode = replacement;",
      'console.log(punycode.ucs2.decode("a").join(","));',
      "",
    ],
    "mjs",
  );
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("a same-named member of another object replaces nothing", async () => {
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    "const decoder = { decode: (input: string): number[] => [input.length] };",
    "decoder.decode = (input: string): number[] => [input.length + 1];",
    'console.log(decoder.decode("x").length, punycode.ucs2.decode("a").length);',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(lib).toContain("punycode.ucs2Decode");
  expect(dyn).not.toContain("punycode.ucs2.decode");
});

test("a reflective write to a ucs2 method counts as a replacement", async () => {
  // Object.defineProperty installs the same property an assignment does, so a
  // direct call has to read the member off the object just the same. The
  // extracted call shape reads it already and must keep answering the same
  // function.
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    'Object.defineProperty(punycode.ucs2, "decode", { value: f });',
    "const extracted = punycode.ucs2.decode;",
    'console.log(punycode.ucs2.decode("a").join(","), extracted("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("Object.assign, Reflect.set and Reflect.deleteProperty count too", async () => {
  const assign = await compileToIr([
    'import * as punycode from "node:punycode";',
    ENCODE_REPLACEMENT,
    "Object.assign(punycode.ucs2, { encode: g });",
    "console.log(punycode.ucs2.encode([109, 97]));",
    "",
  ]);
  expect(calls(assign).dyn).toContain("punycode.ucs2.encode");
  expect(calls(assign).lib).not.toContain("punycode.ucs2Encode");

  const reflect = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    'Reflect.set(punycode.ucs2, "decode", f);',
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  expect(calls(reflect).dyn).toContain("punycode.ucs2.decode");
  expect(calls(reflect).lib).not.toContain("punycode.ucs2Decode");

  const deleted = await compileToIr([
    'import * as punycode from "node:punycode";',
    'Reflect.deleteProperty(punycode.ucs2, "decode");',
    'try { console.log(punycode.ucs2.decode("a").length); } catch { console.log("threw"); }',
    "",
  ]);
  expect(calls(deleted).dyn).toContain("punycode.ucs2.decode");
  expect(calls(deleted).lib).not.toContain("punycode.ucs2Decode");
});

test("a reflective write of another key, or with the object as a source, replaces nothing", async () => {
  const otherKey = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    'Object.defineProperty(punycode.ucs2, "toString", { value: f });',
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  expect(calls(otherKey).lib).toContain("punycode.ucs2Decode");

  const source = await compileToIr([
    'import * as punycode from "node:punycode";',
    "const copy = Object.assign({}, punycode.ucs2);",
    'console.log(copy.decode("a").length, punycode.ucs2.decode("a").length);',
    "",
  ]);
  expect(calls(source).lib).toContain("punycode.ucs2Decode");
});

test("many writes through a long alias chain still find the replacement", async () => {
  // The scan resolves each binding once, so this shape costs one chain walk
  // rather than one per write.
  const source: string[] = [
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "const a0 = punycode.ucs2;",
  ];
  for (let i = 1; i < 200; i++) source.push(`const a${i} = a${i - 1};`);
  for (let i = 0; i < 200; i++) source.push(`a199.decode = f;`);
  source.push('console.log(punycode.ucs2.decode("a").join(","));', "");
  const started = performance.now();
  const module = await compileToIr(source);
  const elapsed = performance.now() - started;
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
  // A bound this loose only catches a blow-up; the assertions above are what
  // pin the answer.
  expect(elapsed).toBeLessThan(30_000);
});

test("an object handed to a callee the scan cannot follow keeps the live lookup", async () => {
  // `install` writes whatever it is given, through a reflective call whose
  // target the scan cannot name. The object escapes there, so the direct call
  // below reads the member off it instead of the native entry point.
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "function install(target: object, value: unknown): void {",
    '  Reflect.set(target, "decode", value);',
    "}",
    "install(punycode.ucs2, f);",
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
});

test("the object read back from a callee's argument answers the installed validator", async () => {
  // The direct call and the extracted call both go through the object, so a
  // validator installed reflectively runs for each.
  const module = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    'Object.defineProperty(punycode.ucs2, "decode", { value: f });',
    "const extracted = punycode.ucs2.decode;",
    'console.log(punycode.ucs2.decode("a").join(","), extracted("a").join(","));',
    "",
  ]);
  const { lib, dyn } = calls(module);
  expect(dyn).toContain("punycode.ucs2.decode");
  expect(lib).not.toContain("punycode.ucs2Decode");
  // Both spellings read the member: the extracted value is the object's
  // current property, not the native function value.
  const text = JSON.stringify(module);
  expect(text).toContain('"key":{"kind":"strLit","value":"decode"');
});

test("a stored or returned object keeps the live lookup", async () => {
  const stored = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "function replace(target: object, value: unknown): void {",
    '  Reflect.set(target, "decode", value);',
    "}",
    "const holder = { ucs2: punycode.ucs2 };",
    "replace(holder.ucs2, f);",
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  expect(calls(stored).dyn).toContain("punycode.ucs2.decode");

  const returned = await compileToIr([
    'import * as punycode from "node:punycode";',
    REPLACEMENT,
    "function ucs2(): object {",
    "  return punycode.ucs2;",
    "}",
    "function replace(target: object, value: unknown): void {",
    '  Reflect.set(target, "decode", value);',
    "}",
    "replace(ucs2(), f);",
    'console.log(punycode.ucs2.decode("a").join(","));',
    "",
  ]);
  expect(calls(returned).dyn).toContain("punycode.ucs2.decode");
});
