/* A JavaScript module that ships a companion declaration (host.d.mts beside
 * host.mjs) is typed for its importers by that declaration: TypeScript
 * resolves `import "./host.mjs"` to it. The implementation may carry JSDoc
 * types of its own that promise more than the declaration does, and a call
 * the declaration accepts must not be refused at the implementation's
 * stricter record (issue 4981): the field the declaration never names is
 * compiled with its undefined arm, so the public-shaped argument widens into
 * the parameter, and a read of that field inside the implementation keeps
 * the undefined arm instead of reading storage no caller set. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule, IrRecordShape, IrType } from "../src/ir/ir.js";

const hostImplementation = `function factory() {
  /** @param {{ ready: boolean; legacy: number }} config */
  return config => config.ready
}
export const open = factory()
`;

const hostPublicDeclaration = `export declare const open: (config: { ready: boolean }) => boolean;
`;

const hostCaller = `import { open } from './host.mjs'
console.log(open({ ready: true }))
`;

interface Built {
  ir: IrModule | null;
  ok: boolean;
  warnings: string[];
  statementsFailed: number;
}

async function build(files: Record<string, string>): Promise<Built> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-js-companion-declaration-"));
  try {
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    const output = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.mjs"), {
      outDir: dir,
      outPath: output,
      outputKind: "ir",
    });
    if (result.artifact === undefined) {
      return {
        ir: null,
        ok: false,
        warnings: result.diagnostics.map((item) => `${item.code}: ${item.message}`),
        statementsFailed: 0,
      };
    }
    return {
      ir: deserializeModule(await readFile(result.artifact.path, "utf8")),
      ok: result.ok,
      warnings: (result.warnings ?? []).map((item) => item.code),
      statementsFailed: result.stats.statementsFailed,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Whether any statement of the module is a deferred runtime fence. */
function hasRuntimeFence(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRuntimeFence);
  if (value === null || typeof value !== "object") return false;
  if ((value as { kind?: string }).kind === "runtimeFence") return true;
  return Object.values(value).some(hasRuntimeFence);
}

function shapeOf(ir: IrModule, type: IrType): IrRecordShape {
  if (type.kind !== "record") throw new Error(`not a record: ${type.kind}`);
  const shape = ir.records?.find((entry) => entry.id === type.shapeId);
  if (shape === undefined) throw new Error(`unknown shape ${type.shapeId}`);
  return shape;
}

/** The record shapes of every function's parameters. */
function parameterShapes(ir: IrModule): IrRecordShape[] {
  return ir.functions.flatMap((fn) =>
    fn.params.flatMap((param) => (param.type.kind === "record" ? [shapeOf(ir, param.type)] : [])),
  );
}

function unionArms(ir: IrModule, type: IrType): IrType[] {
  if (type.kind !== "union") return [type];
  return ir.unions?.find((entry) => entry.id === type.unionId)?.arms ?? [];
}

function hasUndefinedArm(ir: IrModule, type: IrType): boolean {
  return unionArms(ir, type).some((arm) => arm.kind === "undefinedT");
}

/** The type of every field of a parameter record shape. */
function fieldTypes(ir: IrModule, shape: IrRecordShape): Map<string, IrType> {
  return new Map(shape.fields.map((field) => [field.name, field.type]));
}

/** Every node whose `kind` is `kind` in the module's function bodies. */
function nodesOfKind(value: unknown, kind: string, out: Record<string, unknown>[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) nodesOfKind(item, kind, out);
    return out;
  }
  if (value === null || typeof value !== "object") return out;
  const node = value as Record<string, unknown>;
  if (node["kind"] === kind) out.push(node);
  for (const child of Object.values(node)) nodesOfKind(child, kind, out);
  return out;
}

test("a call typed by the companion declaration lowers against the public parameter", async () => {
  const built = await build({
    "host.mjs": hostImplementation,
    "host.d.mts": hostPublicDeclaration,
    "main.mjs": hostCaller,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The implementation keeps every field it documents; the one its module's
  // declaration never names carries the undefined arm a declaration-typed
  // caller leaves absent.
  const shapes = parameterShapes(built.ir!);
  const widened = shapes.find((shape) => shape.fields.some((f) => f.name === "legacy"));
  expect(widened, JSON.stringify(shapes)).toBeDefined();
  const fields = new Map(widened!.fields.map((field) => [field.name, field.type]));
  expect(fields.get("ready")?.kind).toBe("bool");
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("an implementation read of the unguaranteed field keeps its undefined arm", async () => {
  const built = await build({
    "host.mjs": `function factory() {
  /** @param {{ ready: boolean; legacy: number }} config */
  return config => config.ready && config.legacy > 0
}
export const open = factory()
`,
    "host.d.mts": hostPublicDeclaration,
    "main.mjs": hostCaller,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const reads = nodesOfKind(built.ir!.functions, "recordGet").filter(
    (node) => node["field"] === "legacy",
  );
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) expect(hasUndefinedArm(built.ir!, read["type"] as IrType)).toBe(true);
});

test("a field the companion declaration names keeps its declared type", async () => {
  const built = await build({
    "host.mjs": hostImplementation,
    "host.d.mts": `export declare const open: (config: { ready: boolean; legacy: number }) => boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ ready: true, legacy: 4 }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  const shapes = parameterShapes(built.ir!);
  for (const shape of shapes) {
    for (const field of shape.fields) {
      if (field.name === "legacy") expect(hasUndefinedArm(built.ir!, field.type)).toBe(false);
    }
  }
});

test("without a companion declaration the JSDoc parameter stays the contract", async () => {
  const built = await build({
    "host.mjs": hostImplementation,
    "main.mjs": hostCaller,
  });
  expect(built.warnings).toContain("SC6015");
  expect(built.ir).not.toBeNull();
  expect(hasRuntimeFence(built.ir)).toBe(true);
});

test("declaration fields match the exported name they belong to", async () => {
  const built = await build({
    "host.mjs": `function factory() {
  /** @param {{ name: string; token: string }} config */
  return config => config.name
}
export const open = factory()
`,
    "host.d.mts": `export declare const open: (config: { name: string }) => string;
export declare const other: (config: { token: string }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ name: 'test' }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `other` names `token`; it must not make `token` required for `open`.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "token"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const fields = fieldTypes(built.ir!, shape!);
  expect(hasUndefinedArm(built.ir!, fields.get("name")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("token")!)).toBe(true);
});

test("declaration fields match each parameter position", async () => {
  const built = await build({
    "host.mjs": `/**
 * @param {{ name: string; token: string }} first
 * @param {{ token: string }} second
 */
export const pair = (first, second) => first.name + second.token
`,
    "host.d.mts": `export declare const pair: (first: { name: string }, second: { token: string }) => string;
`,
    "main.mjs": `import { pair } from './host.mjs'
console.log(pair({ name: 'a' }, { token: 'b' }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `token` belongs to the second declared parameter only, so the first
  // parameter widens it and the second keeps it required.
  const shapes = parameterShapes(built.ir!);
  const widened = shapes.find(
    (shape) =>
      shape.fields.some((field) => field.name === "name") &&
      shape.fields.some(
        (field) => field.name === "token" && hasUndefinedArm(built.ir!, field.type),
      ),
  );
  expect(widened, JSON.stringify(shapes)).toBeDefined();
  const second = shapes.find(
    (shape) =>
      shape.fields.some((field) => field.name === "token") &&
      !shape.fields.some((field) => field.name === "name"),
  );
  expect(second, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, second!).get("token")!)).toBe(false);
});

test("a field the declaration makes optional carries the undefined arm", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ token: string }} opts */
export const open = opts => opts.token ?? 'default'
`,
    "host.d.mts": `export declare const open: (opts: { token?: string }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({}))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "token"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("token")!)).toBe(true);
  const reads = nodesOfKind(built.ir!.functions, "recordGet").filter(
    (node) => node["field"] === "token",
  );
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) expect(hasUndefinedArm(built.ir!, read["type"] as IrType)).toBe(true);
});

test("nested declaration fields widen the implementation path", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ options: { name: string; token: string } }} config */
export const open = config => config.options.name
`,
    "host.d.mts": `export declare const open: (config: { options: { name: string } }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ options: { name: 'test' } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(options.kind).toBe("record");
  const nested = fieldTypes(built.ir!, shapeOf(built.ir!, options));
  expect(hasUndefinedArm(built.ir!, nested.get("name")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, nested.get("token")!)).toBe(true);
});

test("both export spellings reach the same factory-returned handler", async () => {
  const factory = `function factory() {
  /** @param {{ ready: boolean; legacy: number }} config */
  const handler = config => config.ready
  return handler
}
`;
  const spellings = [
    `${factory}export const open = factory()\n`,
    `${factory}const open = factory()\nexport { open }\n`,
  ];
  for (const host of spellings) {
    const built = await build({
      "host.mjs": host,
      "host.d.mts": `export declare const open: (config: { ready: boolean }) => boolean;
`,
      "main.mjs": `import { open } from './host.mjs'
console.log(open({ ready: true }))
`,
    });
    expect(built.ok, host).toBe(true);
    expect(built.ir, host).not.toBeNull();
    expect(built.statementsFailed, host).toBe(0);
    expect(hasRuntimeFence(built.ir), host).toBe(false);
    const shapes = parameterShapes(built.ir!);
    const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
    expect(shape, `${host}\n${JSON.stringify(shapes)}`).toBeDefined();
    expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("legacy")!), host).toBe(
      true,
    );
  }
});

test("an anonymous default export reaches its declaration", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ ready: boolean; legacy: number }} config */
export default function (config) { return config.ready }
`,
    "host.d.mts": `export default function (config: { ready: boolean }): boolean;
`,
    "main.mjs": `import open from './host.mjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("legacy")!)).toBe(true);
});

test("a declared union keeps the fields every arm shares and widens the rest", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ kind: string; alpha: string; beta: string; shared: string }} config */
export const open = config => config.kind + config.shared
`,
    "host.d.mts": `export declare const open: (
  config:
    | { kind: 'a'; alpha: string; shared: string }
    | { kind: 'b'; beta: string; shared: string }
) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ kind: 'b', beta: 'b', shared: 's' }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // Every arm requires `kind` and `shared`, so the declaration guarantees
  // them; `alpha` and `beta` each belong to one arm only, so a caller may
  // leave either absent.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "shared"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const fields = fieldTypes(built.ir!, shape!);
  expect(hasUndefinedArm(built.ir!, fields.get("kind")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("shared")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("alpha")!)).toBe(true);
  expect(hasUndefinedArm(built.ir!, fields.get("beta")!)).toBe(true);
});

test("a declared union of nested records widens the fields it does not share", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ nested: { name: string; internal: string } }} config */
export const open = config => config.nested.name
`,
    "host.d.mts": `export declare const open: (
  config: { nested: { name: string; other: string } | { name: string; third: string } }
) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ nested: { name: 'n', third: 't' } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // Both arms name `nested.name`, so it stays required; `internal` is named
  // by neither arm and widens inside the nested record.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "nested"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const nested = fieldTypes(built.ir!, shape!).get("nested")!;
  expect(nested.kind).toBe("record");
  const nestedFields = fieldTypes(built.ir!, shapeOf(built.ir!, nested));
  expect(hasUndefinedArm(built.ir!, nestedFields.get("name")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, nestedFields.get("internal")!)).toBe(true);
});

test("an optional declared record field still widens its own fields", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ nested: { name: string; internal: string } }} config */
export const open = config => config.nested.name
`,
    "host.d.mts": `export declare const open: (config: { nested?: { name: string } }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ nested: { name: 'n' } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The optional field carries the undefined arm itself, and the record it
  // names when present widens `internal`, which the declaration never names.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "nested"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const nested = fieldTypes(built.ir!, shape!).get("nested")!;
  expect(hasUndefinedArm(built.ir!, nested)).toBe(true);
  const record = unionArms(built.ir!, nested).find((arm) => arm.kind === "record");
  expect(record, JSON.stringify(unionArms(built.ir!, nested))).toBeDefined();
  const nestedFields = fieldTypes(built.ir!, shapeOf(built.ir!, record!));
  expect(hasUndefinedArm(built.ir!, nestedFields.get("name")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, nestedFields.get("internal")!)).toBe(true);
});

test("a declared void field widens the implementation field it leaves undefined", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ flag: string }} config */
export const open = config => config.flag ?? 'none'
`,
    "host.d.mts": `export declare const open: (config: { flag: void }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ flag: undefined }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "flag"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("flag")!)).toBe(true);
});

test("a deeper chain reaching a factory first does not hide a shallower one", async () => {
  const built = await build({
    "host.mjs": `function leaf() {
  /** @param {{ ready: boolean; legacy: number }} config */
  return config => config.ready
}
function viaReturn() { return leaf() }
function middle() { return viaReturn() }
function shared() { return middle() }
function outer() { return shared() }
const eager = true
export const open = eager ? outer() : shared()
`,
    "host.d.mts": `export declare const open: (config: { ready: boolean }) => boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `outer` reaches `shared` where the remaining depth cannot reach `leaf`;
  // the second branch reaches `shared` shallowly enough to carry its
  // handler, so the handler still widens `legacy`.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("legacy")!)).toBe(true);
});

test("both branch orders of a declaration-or-call export reach the handler", async () => {
  // `cond ? factory : factory()` reaches the same function declaration twice,
  // once as the exported value and once as the factory whose returned handler
  // is the exported value. A declaration visit must not hide the returned
  // handler, whichever branch the source writes first.
  const factory = `function factory() {
  /** @param {{ ready: boolean; legacy: number }} config */
  return config => config.ready
}
const eager = true
`;
  const exports = [
    `${factory}export default (eager ? factory : factory())\n`,
    `${factory}export default (eager ? factory() : factory)\n`,
  ];
  for (const host of exports) {
    const built = await build({
      "host.mjs": host,
      "host.d.mts": `export default function (config: { ready: boolean }): boolean;
`,
      "main.mjs": `import open from './host.mjs'
console.log(open({ ready: true }))
`,
    });
    expect(built.ok, host).toBe(true);
    expect(built.ir, host).not.toBeNull();
    expect(built.warnings, host).toEqual([]);
    expect(built.statementsFailed, host).toBe(0);
    expect(hasRuntimeFence(built.ir), host).toBe(false);
    const shapes = parameterShapes(built.ir!);
    const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
    expect(shape, `${host}\n${JSON.stringify(shapes)}`).toBeDefined();
    const fields = fieldTypes(built.ir!, shape!);
    expect(hasUndefinedArm(built.ir!, fields.get("legacy")!), host).toBe(true);
    expect(hasUndefinedArm(built.ir!, fields.get("ready")!), host).toBe(false);
  }
});
