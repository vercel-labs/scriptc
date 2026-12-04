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
