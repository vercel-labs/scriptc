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
