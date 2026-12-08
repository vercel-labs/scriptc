// Regression tests for four "fallback lowers the subtree twice" compile-cost
// shapes. Each shape nests inside an earlier argument/field/receiver;
// before the fixes a fallback path lowered a subtree, discovered the fast
// path did not apply, discarded the result, and the caller lowered it again,
// doubling the frontend work (and the emitted IR, where the speculative
// lowering allocated hidden locals) per nesting level.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

async function compileIr(source: string): Promise<{ json: string; diagnostics: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-compile-cost-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      return {
        json: "",
        diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
      };
    return { json: JSON.stringify(deserializeModule(await readFile(outPath, "utf8"))), diagnostics: "" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── 1. callable-class computed call with a trailing spread ──────────────

/** `obj[key](arg, ...rest)` over a class instance carrying a `%call` field
 * (the chalk shim's style chain). The spread makes the fast path bail; the
 * argument before it nests the same shape. */
function callableSpread(depth: number): string {
  let expr = 'style[key]("z", ...rest)';
  for (let i = 0; i < depth; i++) expr = `style[key](${expr}, ...rest)`;
  return `interface Style {
  (s: string, ...more: string[]): string;
}
class Style {
  "%call": (s: string, ...more: string[]) => string = (s: string, ...more: string[]): string => "[" + s + "]";
  get m(): Style { return this; }
  [key: string]: any;
}
const style = new Style();
function getKey(): string { return "m"; }
const key: string = getKey();
const rest: string[] = [];
console.log(${expr});
`;
}

const CALLABLE_FAST = `interface Style {
  (...text: string[]): string;
}
class Style {
  "%call": (...text: string[]) => string = (...text: string[]): string => "[" + text.join("|") + "]";
  get m(): Style { return this; }
  [key: string]: any;
}
const style = new Style();
function getKey(): string { return "m"; }
const key: string = getKey();
console.log(style[key]("z"));
`;

test("a trailing spread in a computed callable-class call lowers no argument first", async () => {
  const shallow = await compileIr(callableSpread(3));
  expect(shallow.diagnostics).toBe("");
  const deep = await compileIr(callableSpread(9));
  expect(deep.diagnostics).toBe("");
  // Linear in depth: a constant of the fast-path coverage per level. A
  // doubling fallback would be ~2^6 = 64x across these six levels.
  expect(deep.json.length).toBeLessThan(shallow.json.length * 2.5);
  // The fast path never starts for a spread call, so it allocates no
  // per-argument hidden local at all.
  expect(deep.json).not.toContain("%callableArg");
});

test("a plain computed callable-class call still takes its fast path", async () => {
  const compiled = await compileIr(CALLABLE_FAST);
  expect(compiled.diagnostics).toBe("");
  expect(compiled.json).toContain("%callableArg");
});

// ── 2. stream hook shadow ───────────────────────────────────────────────

/** A write callback nesting another Writable constructor in its body. */
function nestedStream(depth: number): string {
  let body = "callback();";
  for (let i = 0; i < depth; i++)
    body = `new Writable({ write(chunk, encoding, callback) { ${body} } }); callback();`;
  return `import { Writable } from "node:stream";
new Writable({ write(chunk, encoding, callback) { ${body} } });
`;
}

const STREAM_HOOK_READ = `import { Writable } from "node:stream";
const w = new Writable({ write(chunk, encoding, callback) { callback(); } });
console.log(typeof w._write);
`;

test("nested stream constructors lower their bodies once when no hook is read", async () => {
  const shallow = await compileIr(nestedStream(3));
  expect(shallow.diagnostics).toBe("");
  const deep = await compileIr(nestedStream(9));
  expect(deep.diagnostics).toBe("");
  // Before: every body was lowered twice (stream-bound callback + readable
  // shadow), so six more levels multiplied the IR by ~64.
  expect(deep.json.length).toBeLessThan(shallow.json.length * 2.5);
  expect(deep.json).not.toContain("%hookShadow");
});

test("a program that reads a hook by name keeps its shadow", async () => {
  const compiled = await compileIr(STREAM_HOOK_READ);
  expect(compiled.diagnostics).toBe("");
  expect(compiled.json).toContain("%hookShadow");
});

// ── 3. RequestInit fallback ─────────────────────────────────────────────

function pickMethod(request: Request): string {
  return "GET";
}

/** `method: pickMethod(INNER), cache: undefined` — the string method field
 * lowers, then the unsupported cache field makes the fast path bail. */
function nestedRequest(depth: number): string {
  let expr = 'new Request("https://x/", { method: pickMethod(new Request("https://y/", {})), cache: undefined as any })';
  for (let i = 0; i < depth; i++)
    expr = `new Request("https://x/", { method: pickMethod(${expr}), cache: undefined as any })`;
  return `function pickMethod(request: Request): string { return "GET"; }
console.log(${expr}.cache);
`;
}

const REQUEST_STATIC = `const r = new Request("https://x/", { method: "GET", cache: "no-store" });
console.log(r.method, r.cache);
`;

test("a failed RequestInit fast path lowers none of the fields it validated", async () => {
  const shallow = await compileIr(nestedRequest(3));
  expect(shallow.diagnostics).toBe("");
  const deep = await compileIr(nestedRequest(9));
  expect(deep.diagnostics).toBe("");
  // Before: six more levels multiplied the IR by ~4-8x and it kept growing.
  expect(deep.json.length).toBeLessThan(shallow.json.length * 2.5);
  // The failed literal allocates no field locals; the whole literal goes
  // through the checked-dynamic path once.
  expect(deep.json).not.toContain("%requestInit.");
});

test("a supported RequestInit literal still takes its static path", async () => {
  const compiled = await compileIr(REQUEST_STATIC);
  expect(compiled.diagnostics).toBe("");
  expect(compiled.json).toContain("%requestInit.");
});

// ── 4. optional-call tail fallback ──────────────────────────────────────

/** `f(INNER)?.g()` where `f` answers a never-nullish object: `?.` is `.`,
 * and the fallback used to lower `f(INNER)` (and the whole INNER subtree)
 * twice. At depth 20 the old speculative lowering exhausted the
 * per-statement budget and the program was refused; the receiver is now
 * reused, so this compiles. */
function optionalTail(depth: number): string {
  let expr = "f(0)?.g()";
  for (let i = 0; i < depth; i++) expr = `f(${expr})?.g()`;
  return `function f(n: number): { g(): number } {
  return { g() { return n + 1; } };
}
console.log(${expr});
`;
}

test("a never-nullish optional-call tail reuses its lowered receiver", async () => {
  const compiled = await compileIr(optionalTail(20));
  expect(compiled.diagnostics).toBe("");
  expect(compiled.json.length).toBeGreaterThan(0);
});

test("nested never-nullish optional-call tails stay linear in size", async () => {
  const shallow = await compileIr(optionalTail(3));
  expect(shallow.diagnostics).toBe("");
  const deep = await compileIr(optionalTail(9));
  expect(deep.diagnostics).toBe("");
  expect(deep.json.length).toBeLessThan(shallow.json.length * 2.5);
});
