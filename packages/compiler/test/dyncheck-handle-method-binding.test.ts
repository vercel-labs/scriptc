import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function llvmOf(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dyncheck-bind-"));
  await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "llvm" });
    expect(result.ok, JSON.stringify(result.ok ? undefined : result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("dynCheck for a record with callable fields emits an inert bound adapter on handle sources", async () => {
  const ll = await llvmOf(`
interface ErasedReader {
  read(): Promise<{ done: boolean }>;
  cancel?(): Promise<void>;
}
export function convert(raw: unknown): ErasedReader {
  return raw as ErasedReader;
}
console.log(typeof convert);
`);
  expect(ll).toContain("@sc_dcbf_");
  expect(ll).toContain("@sc_dfab_");
  expect(ll).toContain("@scr_dyn_this_push_dyn");
  expect(ll).not.toContain("@scr_dyn_bind");
  const dcbfBody = ll.match(/define internal ptr @sc_dcbf_[^\n]+\{([\s\S]*?)\n\}/)?.[1] ?? "";
  expect(dcbfBody).not.toContain("@scr_dyn_adopt_identity");
});

test("dynCheck for a data-only record emits no bound handle adapter", async () => {
  const ll = await llvmOf(`
interface PlainData {
  name: string;
  count: number;
}
export function convert(raw: unknown): PlainData {
  return raw as PlainData;
}
console.log(typeof convert);
`);
  expect(ll).not.toContain("@sc_dcbf_");
  expect(ll).not.toContain("@sc_dfab_");
});
