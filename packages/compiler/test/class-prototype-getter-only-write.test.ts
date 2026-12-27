import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

async function lower(name: string, source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-reflected-write-"));
  try {
    const entry = join(dir, name),
      output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    return module;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const text = (module: IrModule): string => JSON.stringify(module);

/** A base accessor pair and a derived getter-only override, with the derived
 * prototype defined on by name: the write walks the receiver's prototype
 * view, where the override is what answers it. */
const REFLECTED = `
class Base {
  value = 0;
  get x() {
    return this.value;
  }
  set x(v) {
    this.value = v;
  }
}
class Sub extends Base {
  get x() {
    return this.value * 2;
  }
}
Object.defineProperty(Sub.prototype, "x", {
  get() {
    return this.value * 2;
  },
  configurable: true,
});
const sub = new Sub();
`;

test("strict code throws Node's TypeError for a write the prototype view refuses", async () => {
  const module = await lower(
    "main.js",
    `"use strict";
${REFLECTED}
sub.x = 11;
console.log(sub.value);
`,
  );
  const ir = text(module);
  // The write runs through the view, and its refusal is the assignment's: the
  // bool a refused write answers becomes the TypeError Node throws.
  expect(ir).toContain('"fn":"dyn.reflectSet"');
  expect(ir).toContain('"fn":"error.nodeThrow"');
  expect(ir).toContain("Cannot set property x which has only a getter");
});

test("sloppy code drops a write the prototype view refuses", async () => {
  const module = await lower(
    "main.js",
    `${REFLECTED}
sub.x = 11;
console.log(sub.value);
`,
  );
  const ir = text(module);
  expect(ir).toContain('"fn":"dyn.reflectSet"');
  expect(ir).not.toContain('"fn":"error.nodeThrow"');
});
