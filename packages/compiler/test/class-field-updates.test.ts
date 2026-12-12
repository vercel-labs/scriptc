import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

test.each(["Child.count++", "++Child.count", "Child.count--", "--Child.count"])(
  "updates an inherited static through a subclass name: %s",
  (update) => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-static-update-"));
    try {
      const entry = join(dir, "main.cjs");
      writeFileSync(
        entry,
        `class Base { static count = 1; } class Child extends Base {} console.log(${update}); ${update};`,
      );
      const { coverage } = analyze(entry);
      const diagnostics = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
      expect(diagnostics.filter((d) => d.code === "SC1090")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("refuses updates to readonly static fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-static-readonly-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      "class C { static readonly count = 1; }\n// @ts-expect-error Exercise the compiler backstop too.\nconsole.log(C.count++);\n",
    );
    const { coverage } = analyze(entry);
    expect(
      [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])].some(
        (d) => d.code === "SC1090" && d.message.includes("readonly static"),
      ),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a narrower method parameter is checked at the slot, never stored unchecked", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-override-parameter-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `
class Item { value = 1; }
class DetailedItem extends Item { extra = 2; }
class Base { copy(value: Item): Item { return value; } }
class Child extends Base {
  copy(value: DetailedItem): DetailedItem { console.log(value.extra); return value; }
}
const receiver: Base = new Child();
console.log(receiver.copy(new Item()).value);
`,
    );
    // The override compiles: its slot checks the argument into the declared
    // subclass and throws for the base instance before the body could read
    // a field it does not have (override-parameter-narrowing.ts; the run is
    // pinned in tests/harness/override-parameter-narrowing.test.ts).
    const { coverage } = analyze(entry);
    expect(
      [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])].filter(
        (d) => d.code === "SC1090",
      ),
    ).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The validated IR module a TypeScript source lowers to. */
async function compileIr(source: string): Promise<IrModule> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-static-field-ir-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    writeFileSync(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const module: IrModule = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    return module;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The instance-of tests the static-read helper emits. */
async function staticFieldReadBranches(source: string): Promise<string[]> {
  const module = await compileIr(source);
  const helper = module.functions.find((fn) => fn.name.startsWith("%class.identity:field:"));
  expect(helper).toBeDefined();
  const branches: string[] = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    const node = value as Record<string, unknown>;
    if (node["kind"] === "instanceOf" && typeof node["className"] === "string")
      branches.push(node["className"]);
    for (const child of Object.values(node)) walk(child);
  };
  for (const stmt of helper!.body) walk(stmt);
  return branches;
}

test("a static read through a constructor with no own-property update has no branch", async () => {
  const branches = await staticFieldReadBranches(`
class Base { static table = "base"; }
class Child extends Base {}
class Leaf extends Child {}
const leaf: Base = new Leaf();
console.log((leaf.constructor as typeof Base).table);
`);
  expect(branches).toEqual([]);
});

test("a static read branches only where an own-property update changes the answer", async () => {
  const branches = await staticFieldReadBranches(`
class Base { static table = 1; }
class Updated extends Base {}
class Plain extends Base {}
Updated.table++;
const plain: Base = new Plain();
const updated: Base = new Updated();
console.log((plain.constructor as typeof Base).table, (updated.constructor as typeof Base).table);
`);
  expect(branches.map((name) => name.replace(/^%m\d+\./, ""))).toEqual(["Updated"]);
});

test("a unary minus read creates no static own-property storage", async () => {
  const module = await compileIr(`
class Base { static count = 1; }
class Sub extends Base {}
console.log(-Sub.count, Sub.count);
`);
  const own = (module.globals ?? []).filter((global) => global.id.includes("%own:"));
  expect(own).toEqual([]);
});
