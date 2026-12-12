/* A null or undefined placeholder asserted through `unknown` or `any`
 * (`model: null as unknown as Model`): Node erases both assertions and keeps
 * the unit until a use fails on it. A class, record or array slot cannot hold
 * it, so the build names the cast (SC2017) instead of compiling a TypeError
 * where the value is stored; a slot that holds the unit keeps it. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "../../../index.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

interface Lowered {
  readonly codes: string[];
  readonly messages: string[];
  readonly starts: number[];
  readonly ir: string | null;
}

async function lower(source: string): Promise<Lowered> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-placeholder-")));
  dirs.push(dir);
  await writeFile(join(dir, "main.ts"), source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  const diagnostics = result.ok
    ? "warnings" in result
      ? (result.warnings ?? [])
      : []
    : result.diagnostics;
  return {
    codes: diagnostics.map((d) => d.code),
    messages: diagnostics.map((d) => d.message),
    starts: diagnostics.map((d) => d.loc.start),
    ir: result.ok ? await readFile(outPath, "utf8") : null,
  };
}

const MODEL = "class Model { draws = 0; }\ninterface Point { x: number; y: number }\n";
const STRANDED = "is not representable in a";

describe("a placeholder in a slot that cannot hold it", () => {
  test("the issue's object literal property names the cast", async () => {
    const source = `${MODEL}const player = { model: null as unknown as Model, health: 100 };
function init(): void { player.model = new Model(); }
init();
console.log(player.health, player.model.draws);
`;
    const { codes, messages, starts, ir } = await lower(source);
    expect(ir).toBeNull();
    expect(codes).toEqual(["SC2017"]);
    expect(starts).toEqual([source.indexOf("null as unknown as Model")]);
    expect(messages[0]).toContain("'null as unknown as Model' puts null in a 'Model' slot");
  });

  test.each([
    ["undefined", "const a = { model: undefined as unknown as Model };", "undefined", "Model"],
    ["an inner any", "const a = { model: null as any as Model };", "null", "Model"],
    ["an old-style assertion", "let a: Model = <Model>(<unknown>null);", "null", "Model"],
    [
      "a class field",
      "class A { m: Model = null as unknown as Model; }\nnew A();",
      "null",
      "Model",
    ],
    ["a record", "const a = { at: null as unknown as Point };", "null", "Point"],
    ["an array", "const a: Point[] = undefined as unknown as Point[];", "undefined", "Point[]"],
  ])("%s", async (_name, line, unit, to) => {
    const { codes, messages } = await lower(`${MODEL}${line}\n`);
    expect(codes).toEqual(["SC2017"]);
    expect(messages[0]).toContain(`puts ${unit} in a '${to}' slot`);
  });
});

describe("a placeholder in a slot that holds it", () => {
  test.each([
    [
      "a slot typed with the unit",
      "const a = { model: null as unknown as Model | null }; console.log(a.model === null);",
    ],
    ["an optional slot", "let a = undefined as unknown as Model | undefined; console.log(a);"],
    [
      "a parameter that admits the unit",
      "function f(m: Model | null): void { console.log(m); }\nf(null as unknown as Model);",
    ],
    ["a value nothing stores", "void (null as unknown as Model);"],
  ])("%s compiles without a trap", async (_name, line) => {
    const { codes, ir } = await lower(`${MODEL}${line}\n`);
    expect(codes).toEqual([]);
    expect(ir).not.toBeNull();
    expect(ir).not.toContain(STRANDED);
  });

  test("a primitive slot keeps the stored-value TypeError", async () => {
    const { codes, ir } = await lower(`const s = null as unknown as string;\nconsole.log(s);\n`);
    expect(codes).toEqual([]);
    expect(ir).toContain(`null ${STRANDED} 'string' slot`);
  });
});
