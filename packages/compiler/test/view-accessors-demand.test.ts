/* A boxed class's checked-view accessor table exists for runtime consumers
 * that materialize an instance and read a named property off the view. When
 * no consumer can hold the class, the table is dead weight: every getter it
 * names is kept alive and each becomes an LLVM thunk. These tests compile to
 * IR and check the table is emitted only for a demanded class. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrClassDef, IrModule } from "../src/ir/ir.js";

async function compileToIr(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-view-accessors-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function classDef(mod: IrModule, name: string): IrClassDef {
  const found = (mod.classes ?? []).find(
    (def) => def.name === name || def.name.endsWith(`.${name}`),
  );
  if (found === undefined)
    throw new Error(`no class ${name}: ${(mod.classes ?? []).map((d) => d.name).join(", ")}`);
  return found;
}

const GETTERS = Array.from(
  { length: 10 },
  (_, i) => `  get p${i}(): string { return "v${i}" }`,
).join("\n");

test("a boxed class read through a dynamic member gets no view accessors", async () => {
  const mod = await compileToIr(`
class StyleView {
${GETTERS}
}
const view: any = new StyleView()
console.log(String(view.p3))
`);
  expect(classDef(mod, "StyleView").viewAccessors ?? []).toEqual([]);
  expect(mod.functions.some((fn) => fn.name.startsWith("%class.view:StyleView:"))).toBe(false);
});

test("serializing a class's own fields does not demand its accessors", async () => {
  const mod = await compileToIr(`
class StyleView {
${GETTERS}
  color = "red"
}
console.log(JSON.stringify(new StyleView()))
`);
  expect(classDef(mod, "StyleView").viewAccessors ?? []).toEqual([]);
});

test("an open consumer that can hold the class demands its accessors", async () => {
  const mod = await compileToIr(`
class StyleView {
${GETTERS}
}
const view: any = new StyleView()
structuredClone(view)
`);
  expect((classDef(mod, "StyleView").viewAccessors ?? []).length).toBe(10);
});

test("a class nested in a demanded class's field is demanded too", async () => {
  const mod = await compileToIr(`
class Inner {
  get label(): string { return "inner" }
}
class Outer {
  inner = new Inner()
  get outer(): string { return "outer" }
}
const value = new Outer()
const box: any = new Inner()
structuredClone(value)
`);
  expect((classDef(mod, "Outer").viewAccessors ?? []).length).toBe(1);
  expect((classDef(mod, "Inner").viewAccessors ?? []).length).toBe(1);
});

test("a class only serialized by JSON.stringify keeps its toJSON accessor", async () => {
  const mod = await compileToIr(`
class Secret {
  value = "hunter2"
  get toJSON(): () => unknown {
    return () => ({ value: "[redacted]" });
  }
  get other(): string {
    return "other";
  }
}
const secret: any = new Secret();
JSON.stringify(secret);
`);
  const accessors = classDef(mod, "Secret").viewAccessors ?? [];
  expect(accessors.map((entry) => entry.member)).toEqual(["get:toJSON"]);
});

test("a class returned by a demanded getter keeps its toJSON accessor", async () => {
  const mod = await compileToIr(`
class Inner {
  secret = "hunter2";
  get toJSON(): () => unknown {
    return () => ({ secret: "[redacted]" });
  }
}
class Outer {
  get inner(): Inner {
    return new Inner();
  }
}
JSON.stringify(new Outer(), ["inner", "secret"]);
`);
  expect((classDef(mod, "Inner").viewAccessors ?? []).map((entry) => entry.member)).toEqual([
    "get:toJSON",
  ]);
});

test("a class introduced by a replacer callback keeps its toJSON accessor", async () => {
  const mod = await compileToIr(`
class Secret {
  value = "hunter2";
  get toJSON(): () => unknown {
    return () => ({ value: "[redacted]" });
  }
  get other(): string {
    return "other";
  }
}
const replacer = (key: string, value: unknown): unknown => {
  if (typeof value === "number") return new Secret();
  return value;
};
console.log(JSON.stringify({ a: 1 }, replacer));
`);
  expect((classDef(mod, "Secret").viewAccessors ?? []).map((entry) => entry.member)).toEqual([
    "get:toJSON",
  ]);
});

test("an array replacer opens no class's toJSON accessor", async () => {
  const mod = await compileToIr(`
class Secret {
  value = "hunter2";
  get toJSON(): () => unknown {
    return () => ({ value: "[redacted]" });
  }
}
const secret: any = new Secret();
void secret;
JSON.stringify({ a: 1 }, ["a"]);
`);
  expect(classDef(mod, "Secret").viewAccessors ?? []).toEqual([]);
});

test("an array replacer follows a toJSON getter's callback result", async () => {
  const mod = await compileToIr(`
class Leaf {
  get secret(): string {
    return "hunter2";
  }
  get other(): string {
    return "other";
  }
}
class Root {
  get toJSON(): () => { leaf: Leaf } {
    return () => ({ leaf: new Leaf() });
  }
}
JSON.stringify(new Root(), ["leaf", "secret"]);
`);
  expect((classDef(mod, "Leaf").viewAccessors ?? []).map((entry) => entry.member)).toEqual([
    "get:secret",
    "get:other",
  ]);
});
