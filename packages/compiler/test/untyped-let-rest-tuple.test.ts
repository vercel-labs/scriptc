import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

interface Binding {
  name: string;
  type: { kind: string; unionId?: string };
}

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("an untyped let stores an absent rest-tuple position as string | undefined", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-rest-tuple-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  writeFileSync(
    entry,
    `const t: [...string[]] = [];
let a;
a = t[0];
function f(...xs: [string, ...string[]]) {
  let b;
  b = xs[0];
  return b;
}
console.log(a, f("x"));
`,
  );
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const ir = JSON.parse(readFileSync(outPath, "utf8")) as {
    functions: { locals: Binding[] }[];
    globals: Binding[];
    unions: { id: string; arms: { kind: string }[] }[];
  };
  for (const [name, binding] of [
    ["a", ir.globals.find((candidate) => candidate.name === "a")],
    ["b", ir.functions.flatMap((fn) => fn.locals).find((candidate) => candidate.name === "b")],
  ] as const) {
    const local = binding;
    expect(local?.type.kind, name).toBe("union");
    const union = ir.unions.find((candidate) => candidate.id === local?.type.unionId);
    expect(union?.arms.map((arm) => arm.kind).sort(), name).toEqual(["string", "undefinedT"]);
  }
});

test("rest positions after a required prefix keep undefined in an untyped let", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-rest-tuple-after-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  writeFileSync(
    entry,
    `const f: [string, ...string[]] = ["f"];
let b;
b = f[1];
const h: [first: string, ...rest: string[]] = ["h"];
let d;
d = h[1];
function check(): void {
  const g: [string, number, ...string[]] = ["a", 1];
  let c;
  c = g[2];
  console.log(g[1], g[0], c);
}
check();
console.log(b, d);
`,
  );
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const ir = JSON.parse(readFileSync(outPath, "utf8")) as {
    functions: { locals: Binding[] }[];
    globals: Binding[];
    unions: { id: string; arms: { kind: string }[] }[];
  };
  const bindings = [...ir.functions.flatMap((fn) => fn.locals), ...ir.globals];
  for (const [name, arms] of [
    ["b", ["string", "undefinedT"]],
    ["d", ["string", "undefinedT"]],
    ["c", ["string", "undefinedT"]],
  ] as const) {
    const local = bindings.find((candidate) => candidate.name === name);
    expect(local?.type.kind, name).toBe("union");
    const union = ir.unions.find((candidate) => candidate.id === local?.type.unionId);
    expect(union?.arms.map((arm) => arm.kind).sort(), name).toEqual([...arms]);
  }
});
