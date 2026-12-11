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
import type { IrExpr, IrModule } from "../src/ir/ir.js";

async function lower(source: string, project?: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dynamic-prototype-view-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    if (project !== undefined) await writeFile(join(dir, "tsconfig.json"), project);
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

test("a reflected prototype keeps legacy method decorators compiling", async () => {
  // A decorated method's slot keeps its original-value registration: the
  // decorator lowering requires it, and the full view defines the slots
  // itself.
  const module = await lower(
    `
function plusOne(target: object, key: string, descriptor: PropertyDescriptor) {
  const original = descriptor.value as (this: object) => number;
  descriptor.value = function (this: object) {
    return original.call(this) + 1;
  };
}
class C {
  @plusOne
  m() {
    return 1;
  }
}
const c: any = new C();
const proto: any = (c as any).constructor.prototype;
console.log((c as any).m(), Object.getOwnPropertyNames(proto).length);
`,
    JSON.stringify({
      compilerOptions: { target: "ES2022", strict: true, experimentalDecorators: true },
    }),
  );
  expect(module.globals.some((global) => String(global.id).includes(".original.m"))).toBe(true);
});

test("a reflected prototype defines symbol-keyed members under their symbols", async () => {
  const module = await lower(`
class Coll {
  [Symbol.iterator](): string {
    return "it";
  }
  plain(): number {
    return 1;
  }
}
const c: any = new Coll();
const proto: any = (c as any).constructor.prototype;
console.log(Reflect.ownKeys(proto).length);
`);
  const keys: string[] = [];
  for (const fn of module.functions) {
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      const node = value as Record<string, unknown>;
      const isDefine =
        (node["kind"] === "libCall" && node["fn"] === "dyn.defineProperty") ||
        (node["kind"] === "call" && node["callee"] === "%dyn.class.defineProperty");
      if (isDefine) {
        const key = (node["args"] as IrExpr[])[1];
        if (key?.kind === "dynFrom") keys.push(JSON.stringify(key.value));
        else if (key !== undefined) keys.push(JSON.stringify(key));
      }
      for (const child of Object.values(node)) walk(child);
    };
    walk(fn.body);
  }
  expect(keys.some((key) => key.includes("sym.wellKnown") && key.includes("iterator"))).toBe(true);
  expect(keys.some((key) => key.includes("sym:iterator"))).toBe(false);
});

test("a reflected prototype marks itself reflected", async () => {
  const module = await lower(`
class A {
  m(): number {
    return 1;
  }
}
const a: any = new A();
const proto: any = (a as any).constructor.prototype;
console.log(Object.getOwnPropertyNames(proto).join(","));
`);
  const assigned = module.functions.some((fn) => {
    let found = false;
    const walk = (value: unknown): void => {
      if (found || value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      const node = value as Record<string, unknown>;
      if (
        node["kind"] === "assign" &&
        typeof node["localId"] === "string" &&
        node["localId"].endsWith(".reflected")
      )
        found = true;
      for (const child of Object.values(node)) walk(child);
    };
    walk(fn.body);
    return found;
  });
  expect(assigned).toBe(true);
});
