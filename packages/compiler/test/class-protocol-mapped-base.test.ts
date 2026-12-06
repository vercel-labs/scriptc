import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

test("a class extending a constructor typed with Pick keeps the inherited method", async () => {
  // `Picked` is a mapped type, so the class's base type is not described by a
  // class declaration; the flattened list still holds `m`, and the protocol
  // index must answer from it. Without that, `t: Target = d` is refused with
  // SC1090 because no class that has `m` and `x` is known to implement Target.
  const dir = await mkdtemp(join(tmpdir(), "scriptc-mapped-base-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(
      entry,
      `class Base {
  m(): number { return 1; }
}
type Picked = Pick<Base, "m">;
const Ctor: new () => Picked = Base;
class Derived extends Ctor {
  x: number = 1;
}
interface Target {
  m(): number;
  x: number;
}
const d = new Derived();
const t: Target = d;
console.log(t.m() + t.x);
`,
    );
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
