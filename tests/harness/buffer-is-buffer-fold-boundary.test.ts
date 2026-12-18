/* `Buffer.isBuffer` answers false statically only for primitives. Node's test is
 * an `instanceof Buffer`, which walks the value's prototype chain, and
 * `Object.setPrototypeOf(value, Buffer.from("x"))` gives any object a chain that
 * passes it — Node prints `true` for the record below. A record, array,
 * function, Date or union with such an arm is therefore refused instead of
 * folded to false, while primitives and unions of them keep the static answer
 * (#4975). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

/** The lowered IR for `source`, which must compile. */
async function emittedIr(source: string): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-buffer-isbuffer-ir-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.artifact.path, "utf8");
}

async function refusals(source: string): Promise<readonly string[]> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-buffer-isbuffer-proto-"));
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

/** The pinned Node's answer for `source`, run as an ES module. */
function nodeStdout(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-buffer-isbuffer-node-"));
  const entry = join(dir, "main.mjs");
  writeFileSync(entry, source);
  return execFileSync(process.execPath, [entry], { encoding: "utf8" });
}

function isBufferRefusal(diagnostics: readonly string[]): boolean {
  return diagnostics.some(
    (entry) => entry.startsWith("SC2020 ") && entry.includes("Buffer.isBuffer of"),
  );
}

test("Buffer.isBuffer of a reprototyped record is refused, not folded", async () => {
  const source = `
import { Buffer } from "node:buffer";
const value = { length: 0 };
Object.setPrototypeOf(value, Buffer.from("x"));
console.log(Buffer.isBuffer(value));
`;
  // Node answers true, so a static false would diverge.
  expect(nodeStdout(source)).toBe("true\n");
  expect(isBufferRefusal(await refusals(source))).toBe(true);
});

test("Buffer.isBuffer of a reprototyped array is refused, not folded", async () => {
  const source = `
import { Buffer } from "node:buffer";
const value = [1, 2];
Object.setPrototypeOf(value, Buffer.from("x"));
console.log(Buffer.isBuffer(value));
`;
  expect(nodeStdout(source)).toBe("true\n");
  expect(isBufferRefusal(await refusals(source))).toBe(true);
});

const objectOperands: readonly (readonly [string, string])[] = [
  ["a record", "const value: { length: number } = { length: 0 };"],
  ["an array", "const value = [1, 2];"],
  ["a function", "const value = () => 1;"],
  ["a Date", "const value = new Date(0);"],
  [
    "a Uint16Array | string union",
    'const value = process.argv.length > 2 ? new Uint16Array(2) : "view";',
  ],
  ["a string | record union", 'const value = process.argv.length > 2 ? "text" : { length: 0 };'],
];

for (const [label, declaration] of objectOperands) {
  test(`Buffer.isBuffer of ${label} refuses`, async () => {
    const diagnostics = await refusals(`
import { Buffer } from "node:buffer";
${declaration}
console.log(Buffer.isBuffer(value));
`);
    expect(isBufferRefusal(diagnostics)).toBe(true);
  });
}

test("primitive operands keep the static false", async () => {
  // Every one of these lowers to `false` with its evaluation retained: no
  // runtime buffer test and no union tag test stand in for the answer.
  const ir = await emittedIr(`
import { Buffer } from "node:buffer";
console.log(
  Buffer.isBuffer(null),
  Buffer.isBuffer(undefined),
  Buffer.isBuffer(true),
  Buffer.isBuffer(0),
  Buffer.isBuffer(""),
  Buffer.isBuffer(Symbol("s")),
  Buffer.isBuffer(0n),
);
const either = process.argv.length > 2 ? "text" : 1;
console.log(Buffer.isBuffer(either));
`);
  expect(ir.split('"kind":"boolLit","value":false').length - 1).toBe(8);
  expect(ir).not.toContain('"kind":"unionIsTag"');
  expect(ir).not.toContain('"test":"buffer"');
});
