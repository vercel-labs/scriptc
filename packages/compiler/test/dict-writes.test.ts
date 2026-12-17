/* Tier 1C keeps a known-name write to a dictionary-typed value out of the
 * caller's dynamic tier by calling a shared `%dict.set:<name>` boundary
 * helper. Under --strict an `any`-valued index signature stays dynamic
 * (SC6107); an `unknown`-valued one with a concretely typed right-hand side
 * takes the static tier. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

async function compileToIr(source: string, strict = false): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dict-writes-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath,
      outputKind: "ir",
      ...(strict ? { strict: true } : {}),
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function helperNames(mod: IrModule): string[] {
  return (mod.functions ?? []).map((fn) => fn.name).filter((name) => name.startsWith("%dict."));
}

function tierOf(mod: IrModule, name: string): string | undefined {
  return (mod.functions ?? []).find((fn) => fn.name.endsWith(name))?.tier;
}

const DICT_ANY = `
interface Dict { [key: string]: any }
function write(d: Dict): void {
  d.foo = "red";
  d["bar"] = 1;
}
const d: Dict = {};
write(d);
console.log(d.foo, d.bar);
`;

test("a known-name write through an any-valued dictionary takes the static tier", async () => {
  const mod = await compileToIr(DICT_ANY);
  expect(helperNames(mod)).toEqual(["%dict.set:bar", "%dict.set:foo"]);
  expect(tierOf(mod, "write")).not.toBe("dynamic");
});

test("under --strict an any-valued dictionary write stays dynamic", async () => {
  const mod = await compileToIr(DICT_ANY, true);
  expect(helperNames(mod)).toEqual([]);
  expect(tierOf(mod, "write")).toBe("dynamic");
});

test("under --strict an unknown-valued dictionary with a typed value is static", async () => {
  const mod = await compileToIr(
    `
interface Dict { [key: string]: unknown }
function write(d: Dict): void {
  d.foo = "red";
}
const d: Dict = {};
write(d);
`,
    true,
  );
  expect(helperNames(mod)).toEqual(["%dict.set:foo"]);
  expect(tierOf(mod, "write")).not.toBe("dynamic");
});

test("an untyped right-hand side keeps the dynamic store", async () => {
  const mod = await compileToIr(`
interface Dict { [key: string]: unknown }
function write(d: Dict, untyped: any): void {
  d.foo = untyped;
}
const d: Dict = {};
write(d, 1);
`);
  expect(helperNames(mod)).toEqual([]);
  expect(tierOf(mod, "write")).toBe("dynamic");
});

test("a bare any receiver keeps the dynamic store", async () => {
  const mod = await compileToIr(`
function write(d: any): void {
  d.foo = "red";
}
write({});
`);
  expect(helperNames(mod)).toEqual([]);
  expect(tierOf(mod, "write")).toBe("dynamic");
});

test("a checked record or array written through the helper keeps its identity", async () => {
  // The member's type is checked, so an exact checked cast of the member has
  // to answer the value the program stored: a typed call through that cast
  // mutates the stored array, not a copy of it. The assigned literal is
  // therefore built at its checked type and boxes by reference.
  const mod = await compileToIr(`
interface Item { items: number[] }
interface Dict { [key: string]: unknown }
function write(d: Dict, untyped: any): void {
  d.a = { items: [1] };
  const it = d.a as Item;
  it.items.push(2);
  console.log(it.items.length, untyped);
}
write({}, 1);
`);
  expect(helperNames(mod)).toEqual(["%dict.set:a"]);
  const body = JSON.stringify((mod.functions ?? []).find((fn) => fn.name === "write")?.body);
  expect(body).not.toContain("dynObjLit");
  expect(body).not.toContain("dynArrLit");
  expect(body).toContain('"liveRef":true');
  expect(body).toContain('"kind":"recordLit"');
});

test("a user class named dict keeps its own dynamic-tier entry", async () => {
  // A user class named dict names its methods `%dict.<method>`, as the
  // generated `%dict.set:<name>` boundary helper is named: strict mode still
  // names the user's function and the helper stays unnamed.
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dict-writes-strict-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(
      entry,
      `
interface Dict { [key: string]: unknown }
class dict {
  inspect(rows: any[]): number {
    let n = 0;
    for (const row of rows) n += row.count;
    return n;
  }
}
function write(d: Dict): void {
  d.foo = "red";
}
const d = new dict();
const bag: Dict = {};
write(bag);
console.log(d.inspect([{ count: 1 }]), bag.foo);
`,
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
      strict: true,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const named = (result.warnings ?? []).map((d) => d.message).join("\n");
    expect(named).toContain("dict.inspect");
    expect(named).not.toContain("dict.set");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
