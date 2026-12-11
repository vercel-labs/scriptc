/* A class's shared prototype view, as reached through an untyped value
 * (`(instance as any).constructor.prototype`). The reflection lists what the
 * class declares: its own `constructor`, every declared method and every
 * accessor, in declaration order, with Node's descriptors. Programs that
 * never reflect such a prototype keep the observed-slots-only view. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dynamic-prototype-view-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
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

/** The members a prototype-data helper defines, in definition order: the
 * key and the descriptor fields each definition carries. */
function definedMembers(module: IrModule, helperName: string): DynamicDescriptor[] {
  const helper = module.functions.find((fn) => fn.name === helperName);
  expect(helper, helperName).toBeDefined();
  const initialization = helper!.body[0];
  if (initialization?.kind !== "if") return [];
  const members: DynamicDescriptor[] = [];
  for (const statement of initialization.then) {
    if (statement.kind !== "exprStmt") continue;
    const expr = statement.expr;
    const call =
      expr.kind === "call" && expr.callee === "%dyn.class.defineProperty"
        ? expr
        : expr.kind === "libCall" && expr.fn === "dyn.defineProperty"
          ? expr
          : null;
    if (call === null) continue;
    const key = call.args[1]!;
    const name =
      key.kind === "strLit"
        ? key.value
        : key.kind === "dynFrom" && key.value.kind === "strLit"
          ? key.value.value
          : null;
    expect(name, "a prototype member defined under a named key").not.toBeNull();
    const descriptor = call.args[2]!;
    if (descriptor.kind !== "dynObjLit") continue;
    members.push({
      name: name!,
      fields: descriptor.fields.map((field) => field.key.value),
    });
  }
  return members;
}

/** Member name -> the descriptor field names it defines. */
type DynamicDescriptor = { name: string; fields: string[] };

const CLASS = `
class Base {
  base(): string { return "b"; }
}
class Same extends Base {
  get value(): number { return 1; }
  set value(v: number) {}
  method(): string { return "m"; }
}
`;

test("a reflected dynamic prototype materializes constructor, methods and accessors in order", async () => {
  const module = await lower(`
${CLASS}
const instance: any = new Same();
const proto: any = (instance as any).constructor.prototype;
console.log(Object.getOwnPropertyNames(proto).join(","));
`);
  const members = definedMembers(module, "%prototype.data.Same");
  expect(members.map((member) => member.name)).toEqual(["constructor", "value", "method"]);
  // Node's descriptors: the constructor and the method are writable, the
  // accessor is a get/set pair, and neither is enumerable.
  expect(members[0]!.fields).toEqual(["value", "writable", "enumerable", "configurable"]);
  expect(members[1]!.fields).toEqual(["get", "set", "enumerable", "configurable"]);
  expect(members[2]!.fields).toEqual(["value", "writable", "enumerable", "configurable"]);
  // An inherited method is not an own member of the subclass's prototype.
  expect(members.some((member) => member.name === "base")).toBe(false);
});

test("a program that never reflects a dynamic prototype keeps the observed-slots-only view", async () => {
  const module = await lower(`
${CLASS}
const constructor: any = Same;
console.log(new constructor().method(), Object.getOwnPropertyNames(constructor).length);
`);
  // The class value's prototype data exists, and carries no member: nothing
  // in the program reflected it.
  expect(definedMembers(module, "%prototype.data.Same")).toEqual([]);
});

test("a static prototype view still reflects the shared prototype data", async () => {
  // `Same.prototype` is known statically, so the static path answers; the
  // program also reflects the prototype of a value that crossed into
  // checked-dynamic code, which is the program-wide switch.
  const module = await lower(`
class Same {
  get value(): number { return 1; }
  method(): string { return "m"; }
}
const instance: any = new Same();
console.log(Object.getOwnPropertyNames((instance as any).constructor.prototype).join(","));
console.log(Object.getOwnPropertyNames(Same.prototype).join(","));
`);
  const members = definedMembers(module, "%prototype.data.Same");
  expect(members.map((member) => member.name)).toEqual(["constructor", "value", "method"]);
});

test("accessor reflection through a dynamic constructor reports Node's descriptor shape", async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dynamic-prototype-run-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(
      entry,
      `${CLASS}
const instance = new Same();
const proto: any = (instance as any).constructor.prototype;
const descriptor = Object.getOwnPropertyDescriptor(proto, "value")!;
console.log(
  JSON.stringify(Object.getOwnPropertyNames(proto)),
  typeof descriptor.get,
  typeof descriptor.set,
  descriptor.enumerable,
  descriptor.configurable,
  proto.constructor === Same,
  typeof proto.method,
);
`,
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "app"),
      backend: "llvm",
      optimization: "dev",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    const native = spawnSync(result.binaryPath!, [], { encoding: "utf8" });
    const node = spawnSync(process.execPath, ["--experimental-strip-types", entry], {
      encoding: "utf8",
    });
    expect(native.stderr).toBe("");
    expect(native.stdout).toBe(node.stdout);
    expect(native.stdout).toContain(
      '["constructor","value","method"] function function false true true function',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
