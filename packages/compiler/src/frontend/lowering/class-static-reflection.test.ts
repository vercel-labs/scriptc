/* A class value handed to a reflective operation has a live static table, and
 * every static call reaches it. The class value can be named any way the
 * checker resolves: a local identifier, an import, or a namespace member
 * (`ns.Util`). All of them are one class object, so the lowering they produce
 * must be the same. This compiles the two spellings and compares the helpers
 * the lowering lifts: a reflection the program misses drops helpers a direct
 * spelling emits. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../../index.js";

const CLASS = `export class Util {
  static shout(): string {
    return "native";
  }
}
`;

async function liftedNames(main: string): Promise<string[]> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-static-reflection-")));
  try {
    await writeFile(join(dir, "main.ts"), main);
    await writeFile(join(dir, "b.ts"), CLASS);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(`refused: ${result.diagnostics.map((d) => d.code).join(", ")}`);
    const text = await readFile(outPath, "utf8");
    const names = new Set<string>();
    for (const match of text.matchAll(/"%([A-Za-z][\w.$:-]*)"/g)) names.add(match[1]!);
    return [...names].sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a namespace member and an imported name reach the same reflective class", async () => {
  const direct = await liftedNames(`import { Util } from "./b.ts";
Object.defineProperty(Util, "shout", { value: () => "wrapped" });
console.log(Util.shout());
`);
  const namespace = await liftedNames(`import * as ns from "./b.ts";
Object.defineProperty(ns.Util, "shout", { value: () => "wrapped" });
console.log(ns.Util.shout());
`);
  expect(namespace).toEqual(direct);
});
