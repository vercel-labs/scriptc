import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function compileIr(
  files: Record<string, string>,
): Promise<{ mod: IrModule; warnings: readonly { code: string }[] }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-host-view-"));
  await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      await writeFile(join(dir, rel), content);
    }
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.ok ? undefined : result.diagnostics)).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    return {
      mod: deserializeModule(await readFile(outPath, "utf8")),
      warnings: result.warnings ?? [],
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("assigning ReadableStreamDefaultReader to a structural interface keeps dyn with no SC6001", async () => {
  const { mod, warnings } = await compileIr({
    "main.ts": `
interface ByteReader {
  readonly closed: Promise<void>;
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}
async function drain(r: ByteReader) {
  const step = await r.read();
  r.releaseLock();
  return step.done;
}
const s = new ReadableStream<Uint8Array>();
const raw = s.getReader();
const r: ByteReader = raw;
async function main() {
  console.log((r as unknown) === (raw as unknown), await drain(r));
}
main();
`,
  });
  const drainFn = mod.functions.find((f) => f.name === "drain");
  expect(drainFn?.params[0]?.type).toEqual({ kind: "dyn" });
  expect(warnings.filter((w) => w.code === "SC6001")).toEqual([]);
});

test("assigning ReadableStreamDefaultReader to an external declaration-file structural interface keeps dyn", async () => {
  const { mod, warnings } = await compileIr({
    "types.d.ts": `
export interface ExternalByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}
`,
    "main.ts": `
import type { ExternalByteReader } from "./types.js";
async function take(r: ExternalByteReader) {
  const step = await r.read();
  r.releaseLock();
  return step.done;
}
const s = new ReadableStream<Uint8Array>();
const r: ExternalByteReader = s.getReader();
async function main() {
  console.log(await take(r));
}
main();
`,
  });
  const takeFn = mod.functions.find((f) => f.name === "take");
  expect(takeFn?.params[0]?.type).toEqual({ kind: "dyn" });
  expect(warnings.filter((w) => w.code === "SC6001")).toEqual([]);
});
