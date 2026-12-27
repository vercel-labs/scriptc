import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function emitLlvm(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-abstract-eq-identity-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Date, RegExp, and URL values compare by reference under ==/!=, exactly as
// they do under ===/!==, including across optional union arms. Before the
// identity kinds covered them, every comparison here was refused (SC1040).
const source = `
const dObj = new Date(0);
const d1 = dObj as Date | null;
const d2 = dObj as Date | undefined;
const dn = null as Date | null;
const du = undefined as Date | undefined;
const rObj = /abc/;
const r1 = rObj as RegExp | null;
const r2 = rObj as RegExp | undefined;
const uObj = new URL("https://example.com");
const u1 = uObj as URL | null;
const u2 = uObj as URL | undefined;
console.log(d1 == d2, dn == du, d1 != d2, r1 == r2, r2 != r1, u1 == u2);
`;

test("Date, RegExp, and URL loose equality lowers to reference identity", async () => {
  const llvm = await emitLlvm(source);
  // No operand is converted to a primitive: each pair compares pointers.
  expect(llvm).not.toContain("@scr_date_to_string(");
  expect(llvm).toMatch(/icmp (eq|ne) ptr/);
});
