/* A guarded access to the Buffer constructor's brand check is the check
 * itself. The standard library's Buffer global is never nullish, so the `?.`
 * step folds away and the call lowers exactly as the direct `Buffer.isBuffer`
 * does, predicate narrowing and argument evaluation included (#5461). Only a
 * receiver whose provenance is not the standard library's keeps its guard. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

interface Compiled {
  readonly ok: boolean;
  readonly ir: string;
  readonly diagnostics: readonly string[];
}

/** The lowered IR for `source`, compiled to IR only (no LLVM helper needed). */
async function compiled(source: string): Promise<Compiled> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-buffer-optional-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  if (!result.ok)
    return {
      ok: false,
      ir: "",
      diagnostics: result.diagnostics.map((d) => `${d.code} ${d.message}`),
    };
  return { ok: true, ir: readFileSync(result.artifact.path, "utf8"), diagnostics: [] };
}

/** The lowering of the first function in `ir`, without source positions or
 * paths: two spellings of one call sit at one-character-shifted offsets, and
 * the information that matters is which IR nodes the call produced. */
function firstFunction(ir: string): string {
  const parsed = JSON.parse(ir) as { functions?: unknown[] };
  return JSON.stringify(parsed.functions?.[0] ?? null, (key, value) =>
    ["loc", "source", "sourceFile", "sourceText", "file", "start", "end"].includes(key)
      ? undefined
      : value,
  );
}

function nodeStdout(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-buffer-optional-node-"));
  const entry = join(dir, "main.mjs");
  writeFileSync(entry, source);
  return execFileSync(process.execPath, [entry], { encoding: "utf8" });
}

const guardedSpellings = [
  "globalThis.Buffer?.isBuffer",
  "Buffer?.isBuffer",
  "globalThis?.Buffer?.isBuffer",
] as const;

for (const callee of guardedSpellings) {
  test(`${callee} lowers exactly as the direct call`, async () => {
    const source = (name: string) => `
function check(value: any): boolean {
  return ${name}(value);
}
console.log(check(Buffer.from("a")), check(new Uint8Array(0)), check(null), check({}));
`;
    const guarded = await compiled(source(callee));
    const direct = await compiled(source(callee.replaceAll("?.", ".")));
    expect(guarded.diagnostics).toEqual([]);
    expect(guarded.ok).toBe(true);
    expect(guarded.ir).not.toContain("runtimeFence");
    expect(firstFunction(guarded.ir)).toBe(firstFunction(direct.ir));
  });
}

test("the guarded check is still the runtime brand test", async () => {
  const result = await compiled(`
const parsed: any = JSON.parse('{"length":0}');
console.log(globalThis.Buffer?.isBuffer(parsed), Buffer?.isBuffer(Buffer.from("a")));
`);
  expect(result.diagnostics).toEqual([]);
  expect(result.ir).toContain('"test":"buffer"');
  expect(result.ir).not.toContain("optChain");
});

test("the guarded check still narrows a union at compile time", async () => {
  const result = await compiled(`
function describe(value: Buffer | Uint8Array): string {
  return Buffer?.isBuffer(value) ? value.toString("utf8") : \`view:\${value.length}\`;
}
console.log(describe(Buffer.from("ab")), describe(new Uint8Array(3)));
`);
  expect(result.diagnostics).toEqual([]);
  expect(result.ir).toContain('"fn":"buffer.isBranded"');
});

test("a receiver that is not the standard library's Buffer keeps its guard", async () => {
  const result = await compiled(`
function check(Buffer: any): boolean {
  return Buffer?.isBuffer(1) ?? false;
}
console.log(check(undefined), check({ isBuffer: () => 7 }));
`);
  expect(result.diagnostics).toEqual([]);
  // The local shadows the global: the guard can short-circuit a nullish
  // receiver, so it stays, and no Buffer brand test stands in for it.
  expect(result.ir).toContain('"optChain"');
  expect(result.ir).not.toContain('"test":"buffer"');
});

test("Node answers a guarded and a direct brand check alike", () => {
  const source = `
const buf = Buffer.from("ab");
const view = new Uint8Array(2);
const guarded = (value) => globalThis.Buffer?.isBuffer(value) ?? false;
const direct = (value) => Buffer.isBuffer(value);
console.log(
  [buf, view, null, undefined, "ab", 0, { length: 2 }]
    .map((value) => guarded(value) === direct(value) && guarded(value))
    .join(","),
);
`;
  expect(nodeStdout(source)).toBe("true,false,false,false,false,false,false\n");
});
