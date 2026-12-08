/* `Buffer.isBuffer` answers false statically only for primitives. A `void`
 * operand is not one of them: its type records that the call site discards a
 * result, not that the value is undefined. Node hands a `() => void` slot's
 * caller the function's real return, while the compiler's function adapter
 * discards it, so a `void`-typed call is refused instead of folded (#4975). The
 * union mapper rewrites a `void` constituent to the `undefined` arm, so a source
 * union that mentions `void` refuses too. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

async function refusals(source: string): Promise<readonly string[]> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-buffer-isbuffer-void-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, result.ok ? "compiled but must refuse" : "").toBe(false);
  if (result.ok) return [];
  return result.diagnostics.map((tuple) => `${tuple.code} ${tuple.message}`);
}

test("Buffer.isBuffer of a `() => void` callback call refuses", async () => {
  // Node prints `true` here: the adapter slot is void, but the callee returns
  // a Buffer. Reading the call as a value refuses rather than folding false.
  const diagnostics = await refusals(`
import { Buffer } from "node:buffer";
function check(f: () => void): boolean {
  return Buffer.isBuffer(f());
}
console.log(check((): Buffer => Buffer.from("x")));
`);
  expect(diagnostics.some((d) => d.startsWith("SC1090 "))).toBe(true);
});

test("Buffer.isBuffer of a void-returning call refuses", async () => {
  const diagnostics = await refusals(`
import { Buffer } from "node:buffer";
function nothing(): void {}
console.log(Buffer.isBuffer(nothing()));
`);
  expect(diagnostics.some((d) => d.includes("Buffer.isBuffer of 'void' values"))).toBe(true);
});

test("Buffer.isBuffer of a source union that mentions void refuses", async () => {
  // The mapper keeps only the `undefined` arm for the `void` constituent, so
  // only the source type still reports it.
  const diagnostics = await refusals(`
import { Buffer } from "node:buffer";
const value: string | void = process.argv.length > 2 ? "text" : undefined;
console.log(Buffer.isBuffer(value));
`);
  expect(diagnostics.some((d) => d.startsWith("SC2020 ") && d.includes("Buffer.isBuffer of"))).toBe(
    true,
  );
});
