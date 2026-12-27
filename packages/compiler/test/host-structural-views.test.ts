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

test("mapped runtime views, branded intersections, array unions, and method-only mixed protocols keep dyn", async () => {
  const { mod, warnings } = await compileIr({
    "narrow.d.ts": `
export interface NarrowHeaders {
  has(name: string): boolean;
}
`,
    "main.ts": `
import type { NarrowHeaders } from "./narrow.js";
interface WideHeaders {
  has(name: string): boolean;
  delete(name: string): void;
}
interface PureReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}
class PureCustomReader implements PureReader {
  async read(): Promise<{ done: boolean; value?: Uint8Array }> {
    return { done: true };
  }
  releaseLock(): void {}
}
function asReadonly(w: WideHeaders): Readonly<WideHeaders> {
  return w;
}
function takeMapped(n: NarrowHeaders): boolean {
  return n.has("x");
}
function takeUnion(n: NarrowHeaders | string): boolean {
  return typeof n === "string" ? n.length > 0 : n.has("x");
}
function takeArrayUnion(list: NarrowHeaders[] | string): number {
  return typeof list === "string" ? list.length : list.length;
}
async function takePure(r: PureReader): Promise<boolean> {
  const step = await r.read();
  r.releaseLock();
  return step.done;
}
const raw = new Headers({ x: "1" });
const wide: WideHeaders = raw;
const narrow: NarrowHeaders = asReadonly(wide);
const branded = raw as Headers & { readonly brand?: never };
const list: Headers[] = [raw];
const s = new ReadableStream<Uint8Array>();
async function main() {
  console.log(
    takeMapped(narrow),
    takeUnion(branded),
    takeArrayUnion(list),
    await takePure(s.getReader()),
    await takePure(new PureCustomReader()),
  );
}
main();
`,
  });
  expect(mod.functions.find((f) => f.name === "takeMapped")?.params[0]?.type).toEqual({
    kind: "dyn",
  });
  expect(mod.functions.find((f) => f.name === "takePure")?.params[0]?.type).toEqual({
    kind: "dyn",
  });
  const takeUnionParam = mod.functions.find((f) => f.name === "takeUnion")?.params[0]?.type;
  expect(takeUnionParam?.kind).toBe("dyn");
  const takeArrayUnionParam = mod.functions.find((f) => f.name === "takeArrayUnion")?.params[0]
    ?.type;
  expect(takeArrayUnionParam?.kind).toBe("union");
  if (takeArrayUnionParam?.kind === "union") {
    const arms = mod.unions.find((u) => u.id === takeArrayUnionParam.unionId)?.arms ?? [];
    expect(arms).toContainEqual({ kind: "array", elem: { kind: "dyn" } });
  }
  expect(warnings.filter((w) => w.code === "SC6001")).toEqual([]);
});
