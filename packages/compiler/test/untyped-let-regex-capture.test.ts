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

test("an untyped let storing a regex capture holds string | undefined", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-capture-let-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  writeFileSync(
    entry,
    `const m = /a(b)?/.exec("a");
let g;
g = m![1] || m![2];
console.log(g);
`,
  );
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const ir = JSON.parse(readFileSync(outPath, "utf8")) as {
    functions: { locals: Binding[] }[];
    globals: Binding[];
    unions: { id: string; arms: { kind: string }[] }[];
  };
  const local = [...ir.functions.flatMap((fn) => fn.locals), ...ir.globals].find(
    (l) => l.name === "g",
  );
  expect(local?.type.kind).toBe("union");
  const union = ir.unions.find((u) => u.id === local?.type.unionId);
  expect(union?.arms.map((arm) => arm.kind).sort()).toEqual(["string", "undefinedT"]);
});
