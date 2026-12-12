import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function irOf(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-collection-union-"));
  await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.ok ? undefined : result.diagnostics)).toBe(true);
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The lowered module as text: node kinds and generated local names are what
 * the assertions below look for. */
function lowered(mod: IrModule): string {
  return JSON.stringify(mod);
}

const shape = `
class Holder {
  map: Map<string, number> | undefined;
  other: Map<string, number> | undefined;
  setv: Set<string> | undefined;
  list: number[] | undefined;
  text: string | undefined;
}
const holder = new Holder();
function sideEffect(): number {
  return 1;
}
`;

test("a chained Map call on a ??= receiver lowers to a static intrinsic", async () => {
  const mod = await irOf(`
${shape}
function put(k: string, v: number): void {
  (holder.map ??= new Map()).set(k, v);
}
function read(k: string): number | undefined {
  return (holder.map ??= new Map()).get(k);
}
put("a", 1);
console.log(holder.map?.get("a"), read("b"));
`);
  const text = lowered(mod);
  expect(text).toContain('"mapIntrinsic"');
  expect(text).not.toContain('"dynInvoke"');
  // The receiver evaluates once, into the hidden local the narrowing uses.
  expect(text).toContain("%propertyRecv");
});

test("a chained Set call on a ??= receiver lowers to a static intrinsic", async () => {
  const mod = await irOf(`
${shape}
function add(v: string): void {
  (holder.setv ??= new Set()).add(v);
}
add("a");
console.log(holder.setv?.size);
`);
  const text = lowered(mod);
  expect(text).toContain('"setIntrinsic"');
  expect(text).not.toContain('"dynInvoke"');
  expect(text).toContain("%propertyRecv");
});

test("||=, plain assignment, conditional and comma receivers lower statically", async () => {
  const mod = await irOf(`
${shape}
function fill(flag: boolean): void {
  (holder.other ||= new Map()).set("a", 1);
  (holder.map = new Map()).set("b", 2);
  const current = holder.map;
  (flag ? current : new Map<string, number>()).set("c", 3);
  (sideEffect(), holder.map ??= new Map()).set("d", 4);
}
fill(true);
console.log(holder.map?.get("d"), holder.other?.get("a"));
`);
  const text = lowered(mod);
  expect(text).toContain('"mapIntrinsic"');
  expect(text).not.toContain('"dynInvoke"');
});

test("array and string method calls on assignment receivers keep their intrinsics", async () => {
  const mod = await irOf(`
${shape}
function touch(): void {
  (holder.list ??= []).push(1);
  (holder.text ??= "").toUpperCase();
}
touch();
console.log(holder.list?.length, holder.text);
`);
  const text = lowered(mod);
  expect(text).toContain('"arrIntrinsic"');
  expect(text).toContain('"strIntrinsic"');
  expect(text).not.toContain('"dynInvoke"');
});
