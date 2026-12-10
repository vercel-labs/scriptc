/* A statically typed Object.getPrototypeOf site names one class. The
 * generated prototype helper's own dynamic fallback also calls
 * dyn.getPrototype, but that is compiler scaffolding, not a user reflection
 * site: it must not open the census and emit %prototype.data for every
 * boxed class. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const SOURCE = `
class Alpha {
  greet(): string {
    return "alpha";
  }
}
class Beta {
  other(): string {
    return "beta";
  }
}
const a = new Alpha();
const b: any = new Beta();
const proto: any = Object.getPrototypeOf(a);
console.log(proto.greet.call(a), b.other());
`;

test("only the reflected class gets %prototype.data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-prototype-reach-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, SOURCE);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod: IrModule = deserializeModule(await readFile(outPath, "utf8"));
    const names = (mod.functions ?? []).map((fn) => fn.name);
    expect(names).toContain("%prototype.data.Alpha");
    expect(names).not.toContain("%prototype.data.Beta");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reflection inside user classes named dyn, obj or dict is still reflection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-prototype-dyn-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(
      entry,
      `
class Target {
  greet(): string { return "hello"; }
}
class dyn {
  target(): any {
    return Object.getPrototypeOf(new Target());
  }
}
class obj {
  keys(): any {
    return Object.getPrototypeOf(new Target());
  }
}
class dict {
  inspect(): any {
    return Object.getPrototypeOf(new Target());
  }
}
const d: any = new dyn();
const o: any = new obj();
const c: any = new dict();
console.log(d.target().greet.call(new Target()), o.keys(), c.inspect());
`,
    );
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod: IrModule = deserializeModule(await readFile(outPath, "utf8"));
    expect((mod.functions ?? []).map((fn) => fn.name)).toContain("%prototype.data.Target");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
