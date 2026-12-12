import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const repoRoot = join(import.meta.dirname, "../../..");

async function irOf(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-record-view-"));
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

const source = `
class Window {
  #width = 640;
  label = "win";
  get width(): number { return this.#width; }
  set width(value: number) { this.#width = value; }
  resize(delta: number): number { this.#width += delta; return this.#width; }
}
const win = new Window();
const view = win as unknown as Record<string, any>;
view.width = 800;
const key = "label";
const { [key]: label } = win as any;
console.log(view.label, label, (view as any).resize(1));
`;

test("a class instance viewed through Record<string, any> stays a live value", async () => {
  const mod = await irOf(source);
  const text = JSON.stringify(mod);
  // The instance boxes as a live reference, so the view denotes it.
  expect(text).toContain('"liveRef":true');
  // Members are read (and the computed key looked up) through the runtime.
  expect(text).toContain('"dynKeyGet"');
  expect(text).not.toContain('"runtimeFence"');
});

test("computed destructuring of a class instance reads a computed member", async () => {
  const mod = await irOf(`
class Point { x = 1; y = 2; }
const p = new Point();
const key = "y";
const { [key]: value } = p as any;
console.log(value);
`);
  const text = JSON.stringify(mod);
  expect(text).toContain('"dynKeyGet"');
  expect(text).not.toContain('"runtimeFence"');
});
