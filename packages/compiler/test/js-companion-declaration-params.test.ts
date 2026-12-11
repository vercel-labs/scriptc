/* A JavaScript module that ships a companion declaration (host.d.mts beside
 * host.mjs) is typed for its importers by that declaration: TypeScript
 * resolves `import "./host.mjs"` to it. The implementation may carry JSDoc
 * types of its own that promise more than the declaration does, and a call
 * the declaration accepts must not be refused at the implementation's
 * stricter record (issue 4981): the field the declaration never names is
 * compiled with its undefined arm, so the public-shaped argument widens into
 * the parameter, and a read of that field inside the implementation keeps
 * the undefined arm instead of reading storage no caller set. A CommonJS
 * module names the same values through its `module.exports` and `exports`
 * bindings, which its `.d.cts` companion declares as `export = value` and
 * `export declare function name`. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { takeDeclaredShapeExpansions } from "../src/frontend/lowering/js-public-params.js";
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

/** The record a field's type holds, whether the type names it directly or as
 * one arm of a union. */
function recordOfType(ir: IrModule, type: IrType): IrRecordShape | undefined {
  const arm = unionArms(ir, type).find((candidate) => candidate.kind === "record");
  return arm === undefined ? undefined : shapeOf(ir, arm);
}

/** The record one level of array elements holds, when a field's type is an
 * array of records or a union that carries an array arm. */
function elementRecordOf(ir: IrModule, type: IrType): IrRecordShape | undefined {
  const arm = unionArms(ir, type).find((candidate) => candidate.kind === "array");
  if (arm === undefined || arm.kind !== "array") return undefined;
  return recordOfType(ir, arm.elem);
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

test("a destructured JSDoc record parameter widens against the same declaration", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ ready: boolean; legacy: number }} config */
export const open = ({ ready, legacy }) => ready && legacy !== undefined
`,
    "host.d.mts": hostPublicDeclaration,
    "main.mjs": hostCaller,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The pattern binds out of the same record at the same parameter position
  // as an identifier name would, so the record widens the same way: `ready`
  // is declared and keeps its type, `legacy` is not and carries the
  // undefined arm.
  const shapes = parameterShapes(built.ir!);
  const widened = shapes.find((shape) => shape.fields.some((field) => field.name === "legacy"));
  expect(widened, JSON.stringify(shapes)).toBeDefined();
  const fields = fieldTypes(built.ir!, widened!);
  expect(fields.get("ready")?.kind).toBe("bool");
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
  // The prologue read that binds `legacy` keeps that undefined arm.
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

test("a nested declaration field typed any widens the implementation fields inside it", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ options: { name: string; token: string } }} config */
export const open = config => config.options.name
`,
    "host.d.mts": `export declare const open: (config: { options: any }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ options: { name: 'test' } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `any` names no field and guarantees none inside the value, so every
  // field the implementation holds there widens, not only the fields the
  // declaration names at the outer level.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(hasUndefinedArm(built.ir!, options)).toBe(true);
  const record = unionArms(built.ir!, options).find((arm) => arm.kind === "record");
  expect(record, JSON.stringify(unionArms(built.ir!, options))).toBeDefined();
  const nestedFields = fieldTypes(built.ir!, shapeOf(built.ir!, record!));
  expect(hasUndefinedArm(built.ir!, nestedFields.get("name")!)).toBe(true);
  expect(hasUndefinedArm(built.ir!, nestedFields.get("token")!)).toBe(true);
});

test("a nested declaration field typed unknown widens every implementation field below it", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ options: { inner: { name: string; token: string } } }} config */
export const open = config => config.options.inner.name
`,
    "host.d.mts": `export declare const open: (config: { options: unknown }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ options: { inner: { name: 'test' } } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `unknown` guarantees nothing inside the value at any depth, so the
  // widening reaches the record the implementation holds below it too.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(hasUndefinedArm(built.ir!, options)).toBe(true);
  const optionsRecord = unionArms(built.ir!, options).find((arm) => arm.kind === "record");
  expect(optionsRecord, JSON.stringify(unionArms(built.ir!, options))).toBeDefined();
  const inner = fieldTypes(built.ir!, shapeOf(built.ir!, optionsRecord!)).get("inner")!;
  expect(hasUndefinedArm(built.ir!, inner)).toBe(true);
  const innerRecord = unionArms(built.ir!, inner).find((arm) => arm.kind === "record");
  expect(innerRecord, JSON.stringify(unionArms(built.ir!, inner))).toBeDefined();
  const innerFields = fieldTypes(built.ir!, shapeOf(built.ir!, innerRecord!));
  expect(hasUndefinedArm(built.ir!, innerFields.get("name")!)).toBe(true);
  expect(hasUndefinedArm(built.ir!, innerFields.get("token")!)).toBe(true);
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

test("a union arm that types a field any keeps what it widens inside that field", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ mode: string; options: { name: string } }} config */
export const open = config => config.mode
`,
    "host.d.mts": `export declare const open: (
  config: { mode: 'typed'; options: any } | { mode: 'other' }
) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ mode: 'typed', options: {} }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The `other` arm leaves `options` out, so a caller may omit the field and
  // it keeps the undefined arm. The `typed` arm accepts the field, typed
  // `any`, so nothing inside its value is guaranteed and the record the
  // implementation holds there widens too: dropping a field because the other
  // arm does not name it would leave `options.name` required.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(hasUndefinedArm(built.ir!, options)).toBe(true);
  const nested = recordOfType(built.ir!, options);
  expect(nested, JSON.stringify(unionArms(built.ir!, options))).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, nested!).get("name")!)).toBe(true);
});

test("overloads that disagree about a field keep what the arm naming it widens", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ mode: string; options: { name: string } }} config */
export function open(config) {
  return config.mode
}
`,
    "host.d.mts": `export declare function open(config: { mode: 'typed'; options: any }): string;
export declare function open(config: { mode: 'other' }): string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ mode: 'typed', options: {} }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // Only one overload names `options`, and it types it `any`, so the field is
  // unguaranteed and everything the implementation holds inside it widens.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(hasUndefinedArm(built.ir!, options)).toBe(true);
  const nested = recordOfType(built.ir!, options);
  expect(nested, JSON.stringify(unionArms(built.ir!, options))).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, nested!).get("name")!)).toBe(true);
});

test("one export alias naming a field any keeps the widening for every alias", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ mode: string; options: { name: string } }} config */
const take = config => config.mode
export { take as open, take as alternate }
`,
    "host.d.mts": `export declare const open: (config: { mode: 'typed'; options: any }) => string;
export declare const alternate: (config: { mode: 'other' }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ mode: 'typed', options: {} }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The aliases share one function value, so the field stays unguaranteed for
  // `alternate` and keeps widening the record for callers that supply it.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "options"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const options = fieldTypes(built.ir!, shape!).get("options")!;
  expect(hasUndefinedArm(built.ir!, options)).toBe(true);
  const nested = recordOfType(built.ir!, options);
  expect(nested, JSON.stringify(unionArms(built.ir!, options))).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, nested!).get("name")!)).toBe(true);
});

test("a recursive implementation record widens inside the field typed unknown", async () => {
  const built = await build({
    "host.mjs": `/**
 * @typedef {object} Link
 * @property {string} name
 * @property {Link} [next]
 */
/** @param {Link} config */
export const open = config => (config.next === undefined ? config.name : config.next.name)
`,
    "host.d.mts": `export declare const open: (config: { name: string; next: unknown }) => string;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ name: 'root', next: {} }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `next` is typed `unknown`, so the record that field holds widens too: the
  // record reaches itself, and the widening it needs under `next` is a
  // different question from the one its outer frame asked even though both
  // name the same layout. The walk therefore widens it instead of stopping at
  // the layout's first occurrence, and the repeat names the widened layout
  // already under construction.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "next"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const next = recordOfType(built.ir!, fieldTypes(built.ir!, shape!).get("next")!);
  expect(
    next,
    JSON.stringify(unionArms(built.ir!, fieldTypes(built.ir!, shape!).get("next")!)),
  ).toBeDefined();
  // Depth one: the record under `next` widened its own fields.
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, next!).get("name")!)).toBe(true);
  // Depth two: `next.next` names the same widened layout, not the
  // implementation's original one, so its fields stay widened too.
  const nextNextType = fieldTypes(built.ir!, next!).get("next")!;
  expect(hasUndefinedArm(built.ir!, nextNextType)).toBe(true);
  const nextNext = recordOfType(built.ir!, nextNextType);
  expect(nextNext, JSON.stringify(unionArms(built.ir!, nextNextType))).toBeDefined();
  expect(nextNext!.id).toBe(next!.id);
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, nextNext!).get("name")!)).toBe(true);
  // Every level names that same widened layout rather than minting a fresh
  // one, so traversal closes on the widened back-edge.
  let depthType = nextNextType;
  for (let depth = 2; depth <= 5; depth++) {
    const record = recordOfType(built.ir!, depthType);
    expect(record, `depth ${depth}`).toBeDefined();
    expect(record!.id, `depth ${depth}`).toBe(next!.id);
    expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, record!).get("name")!)).toBe(true);
    depthType = fieldTypes(built.ir!, record!).get("next")!;
  }
});

test("a CommonJS exports binding reaches the companion declaration", async () => {
  const built = await build({
    "host.cjs": `/** @param {{ ready: boolean; legacy: number }} config */
function open(config) {
  return config.ready
}
exports.open = open
`,
    "host.d.cts": `export declare function open(config: { ready: boolean }): boolean;
`,
    "main.mjs": `import { open } from './host.cjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // `exports.open = open` is how this module exports `open`; the declaration
  // types that parameter, so `legacy` widens and `ready` keeps its type.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const fields = fieldTypes(built.ir!, shape!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a CommonJS module.exports value reaches its export-equals declaration", async () => {
  const built = await build({
    "host.cjs": `/** @param {{ ready: boolean; legacy: number }} config */
function open(config) {
  return config.ready
}
module.exports = open
`,
    "host.d.cts": `declare function open(config: { ready: boolean }): boolean;
export = open;
`,
    "main.mjs": `import open from './host.cjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // The value the importer receives is the module's own, which the
  // declaration types with `export = open`, so the same widening applies.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("legacy")!)).toBe(true);
});

test("a CommonJS module.exports object names each function it exports", async () => {
  const built = await build({
    "host.cjs": `/** @param {{ ready: boolean; legacy: number }} config */
function open(config) {
  return config.ready
}
module.exports = { open }
`,
    "host.d.cts": `export declare function open(config: { ready: boolean }): boolean;
`,
    "main.mjs": `import { open } from './host.cjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, shape!).get("legacy")!)).toBe(true);
});

test("a CommonJS module.exports object method reaches the companion declaration", async () => {
  const built = await build({
    "host.cjs": `module.exports = {
  /** @param {{ ready: boolean; legacy: number }} config */
  open(config) {
    return config.ready
  },
}
`,
    "host.d.cts": `export declare function open(config: { ready: boolean }): boolean;
`,
    "main.mjs": `import { open } from './host.cjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  // A method entry is the function value the object literal exports, so the
  // declaration types its parameter: `legacy` widens, `ready` keeps its type.
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "legacy"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const fields = fieldTypes(built.ir!, shape!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a declared array of records widens the element fields it does not name", async () => {
  // Every spelling of "array of T" guarantees the same thing about each
  // element, so each widens the element record the implementation holds.
  const declarations = [
    `{ items: { ready: boolean }[] }`,
    `{ items: Array<{ ready: boolean }> }`,
    `{ items: ReadonlyArray<{ ready: boolean }> }`,
    `{ items: readonly { ready: boolean }[] }`,
  ];
  for (const declared of declarations) {
    const built = await build({
      "host.mjs": `/** @param {{ items: { ready: boolean; legacy: number }[] }} config */
export const open = config => config.items.length
`,
      "host.d.mts": `export declare const open: (config: ${declared}) => number;
`,
      "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
    });
    expect(built.ok, declared).toBe(true);
    expect(built.ir, declared).not.toBeNull();
    expect(built.warnings, declared).toEqual([]);
    expect(built.statementsFailed, declared).toBe(0);
    expect(hasRuntimeFence(built.ir), declared).toBe(false);
    const shapes = parameterShapes(built.ir!);
    const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
    expect(shape, `${declared}\n${JSON.stringify(shapes)}`).toBeDefined();
    const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
    expect(element, declared).toBeDefined();
    const fields = fieldTypes(built.ir!, element!);
    expect(hasUndefinedArm(built.ir!, fields.get("ready")!), declared).toBe(false);
    expect(hasUndefinedArm(built.ir!, fields.get("legacy")!), declared).toBe(true);
  }
});

test("an optional or nullable declared array of records widens its element fields", async () => {
  const declarations = [
    `{ items?: { ready: boolean }[] }`,
    `{ items: { ready: boolean }[] | null }`,
    `{ items?: { ready: boolean }[] | null }`,
  ];
  for (const declared of declarations) {
    const built = await build({
      "host.mjs": `/** @param {{ items?: { ready: boolean; legacy: number }[] | null }} config */
export const open = config =>
  config.items === undefined || config.items === null ? 0 : config.items.length
`,
      "host.d.mts": `export declare const open: (config: ${declared}) => number;
`,
      "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
    });
    expect(built.ok, declared).toBe(true);
    expect(built.ir, declared).not.toBeNull();
    expect(built.statementsFailed, declared).toBe(0);
    expect(hasRuntimeFence(built.ir), declared).toBe(false);
    const shapes = parameterShapes(built.ir!);
    const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
    expect(shape, `${declared}\n${JSON.stringify(shapes)}`).toBeDefined();
    const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
    expect(element, declared).toBeDefined();
    const fields = fieldTypes(built.ir!, element!);
    expect(hasUndefinedArm(built.ir!, fields.get("ready")!), declared).toBe(false);
    expect(hasUndefinedArm(built.ir!, fields.get("legacy")!), declared).toBe(true);
  }
});

test("a declared array of arrays of records widens the innermost element fields", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ grid: { ready: boolean; legacy: number }[][] }} config */
export const open = config => config.grid.length
`,
    "host.d.mts": `export declare const open: (config: { grid: { ready: boolean }[][] }) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ grid: [[{ ready: true }]] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "grid"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  // `grid` is an array of arrays of records: one more level of elements holds
  // the record the declaration names fields of.
  const grid = unionArms(built.ir!, fieldTypes(built.ir!, shape!).get("grid")!).find(
    (arm) => arm.kind === "array",
  );
  expect(grid?.kind).toBe("array");
  const element = grid?.kind === "array" ? elementRecordOf(built.ir!, grid.elem) : undefined;
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a declared record inside an array element widens the fields it does not name", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ items: { ready: boolean; meta: { name: string; token: string } }[] }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (
  config: { items: { ready: boolean; meta: { name: string } }[] }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true, meta: { name: 'test' } }] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
  expect(element).toBeDefined();
  const elementFields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, elementFields.get("ready")!)).toBe(false);
  const meta = recordOfType(built.ir!, elementFields.get("meta")!);
  expect(meta).toBeDefined();
  const metaFields = fieldTypes(built.ir!, meta!);
  expect(hasUndefinedArm(built.ir!, metaFields.get("name")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, metaFields.get("token")!)).toBe(true);
});

test("a declared union of arrays of records widens the element fields they share", async () => {
  // Both arms of the declared field are arrays, so an element is guaranteed
  // the fields the arms share (`ready`) and nothing only one arm names.
  const built = await build({
    "host.mjs": `/** @param {{ items: { ready: boolean; legacy: number }[] }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (
  config: { items: { ready: boolean }[] | { ready: boolean; extra: string }[] }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a declared tuple of records widens the positional element fields", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ pair: [{ ready: boolean; legacy: number }, string] }} config */
export const open = config => config.pair[0].ready
`,
    "host.d.mts": `export declare const open: (
  config: { pair: [{ ready: boolean }, string] }
) => boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ pair: [{ ready: true }, 'test'] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "pair"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const pair = shapeOf(built.ir!, fieldTypes(built.ir!, shape!).get("pair")!);
  expect(pair.tuple).toBe(true);
  const positions = fieldTypes(built.ir!, pair);
  expect(positions.get("1")?.kind).toBe("string");
  const element = recordOfType(built.ir!, positions.get("0")!);
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("an implementation read inside an array element keeps its undefined arm", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ items: { ready: boolean; legacy: number }[] }} config */
export const open = config => config.items.length > 0 && config.items[0].legacy > 0
`,
    "host.d.mts": `export declare const open: (config: { items: { ready: boolean }[] }) => boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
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

test("a declared rest tuple of records widens the elements an implementation array holds", async () => {
  // The declaration's `[Public, ...Public[]]` and the implementation's
  // `[Internal, ...Internal[]]` are both homogeneous leading-required rest
  // tuples, which the IR maps to an array: the element shape the declaration
  // guarantees widens the elements the array holds.
  const built = await build({
    "host.mjs": `/** @param {{ items: [{ ready: boolean; legacy: number }, ...{ ready: boolean; legacy: number }[]] }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (
  config: { items: [{ ready: boolean }, ...{ ready: boolean }[]] }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a declared fixed tuple of records widens the elements an implementation array holds", async () => {
  // A fixed declared tuple names no rest element, so every index of the
  // sequence it describes carries the shape its positions share.
  const built = await build({
    "host.mjs": `/** @param {{ items: { ready: boolean; legacy: number }[] }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (
  config: { items: [{ ready: boolean }, { ready: boolean }] }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }, { ready: false }] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a declared union of an array and a tuple keeps the element fields both guarantee", async () => {
  // Both arms of the declared field are sequences, so an element is
  // guaranteed the fields every arm names at every index: `ready` stays
  // required, and only the implementation's own `legacy` widens.
  const built = await build({
    "host.mjs": `/** @param {{ items: { ready: boolean; legacy: number }[] }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (
  config: { items: { ready: boolean }[] | [{ ready: boolean }] }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [{ ready: true }] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "items"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const element = elementRecordOf(built.ir!, fieldTypes(built.ir!, shape!).get("items")!);
  expect(element).toBeDefined();
  const fields = fieldTypes(built.ir!, element!);
  expect(hasUndefinedArm(built.ir!, fields.get("ready")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, fields.get("legacy")!)).toBe(true);
});

test("a recursive array of an any declaration is checked without recursing forever", async () => {
  // `Nest` is `Nest[]`, and the declaration types the position `any`: the
  // repeated (implementation type, declared shape) pair stops at the first
  // repeat instead of descending the same element type forever.
  const built = await build({
    "host.mjs": `/** @typedef {Nest[]} Nest */
/** @param {{ items: Nest }} config */
export const open = config => config.items.length
`,
    "host.d.mts": `export declare const open: (config: { items: any }) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ items: [[[]]] }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
});

test("a recursive record widens under each nested guarantee the declaration names", async () => {
  // The implementation's `Node` contains itself, and the declaration
  // guarantees its fields at one nesting level but not at the next: the same
  // implementation type under another declared shape is still checked, so the
  // inner `next` record carries `extra` with the undefined arm.
  const built = await build({
    "host.mjs": `/** @typedef {{ label: string; extra: number; next: Node | null }} Node */
/** @param {{ node: Node }} config */
export const open = config => config.node.next?.extra ?? 0
`,
    "host.d.mts": `export declare const open: (
  config: { node: { label: string; extra: number; next: { label: string } } }
) => number;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ node: { label: 'a', extra: 1, next: { label: 'b' } } }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  expect(hasRuntimeFence(built.ir)).toBe(false);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "node"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  const node = recordOfType(built.ir!, fieldTypes(built.ir!, shape!).get("node")!);
  expect(node).toBeDefined();
  const nodeFields = fieldTypes(built.ir!, node!);
  expect(hasUndefinedArm(built.ir!, nodeFields.get("label")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, nodeFields.get("extra")!)).toBe(false);
  const next = recordOfType(built.ir!, nodeFields.get("next")!);
  expect(next).toBeDefined();
  const nextFields = fieldTypes(built.ir!, next!);
  expect(hasUndefinedArm(built.ir!, nextFields.get("label")!)).toBe(false);
  expect(hasUndefinedArm(built.ir!, nextFields.get("extra")!)).toBe(true);
});

/** The record types of a declaration whose every level names the next one
 * `fanout` times: the types number `levels`, the paths through them
 * `fanout` to the `levels` power. */
function sharedRecordLevels(levels: number, fanout: number): string {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const lines: string[] = [];
  for (let level = levels - 1; level >= 0; level--) {
    const next = level === levels - 1 ? "string" : `Level${String(level + 1)}`;
    const fields = names.slice(0, fanout).map((name) => `${name}: ${next}`);
    lines.push(`interface Level${String(level)} { ${fields.join("; ")} }`);
  }
  return lines.join("\n");
}

test("a deep shared record declaration collects once per type, not once per path", async () => {
  const levels = 8;
  const fanout = 6;
  takeDeclaredShapeExpansions();
  const built = await build({
    "host.mjs": `/** @param {{ ready: boolean }} config */
export function open(config) {
  return config.ready
}
`,
    "host.d.mts": `${sharedRecordLevels(levels, fanout)}
export declare function open(config: Level0): boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ ready: true }))
`,
  });
  const expansions = takeDeclaredShapeExpansions();
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  // Eight record types below the parameter and one primitive, however many
  // paths reach them; a collector that followed every path would expand 6^8.
  expect(expansions).toBeLessThanOrEqual(2 * levels);
});

test("a companion declaration's shared shape is not reused under a type it reached", async () => {
  // `Root` names `B` at `first.b` and again at `second.b` through `A`, both at
  // the same depth. The shape the first path finished for `B` names `A`, whose
  // own `b` the second path must not carry while `A` is under way: nothing
  // inside `second.b.a` is guaranteed, so the field the implementation names
  // there widens.
  const built = await build({
    "host.mjs": `/** @param {{ next: { next: { next: { next: { next: { second: { b: { a: { b: string } } } } } } } } }} config */
export function open(config) {
  return config.next.next.next.next.next.second.b.a.b
}
`,
    "host.d.mts": `interface A { b: B }
interface B { a: A }
interface Root { first: { b: B }; second: A }
interface Level1 { next: Root }
interface Level2 { next: Level1 }
interface Level3 { next: Level2 }
interface Level4 { next: Level3 }
interface Level5 { next: Level4 }
export declare function open(config: Level5): boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
export const handler = open
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.warnings).toEqual([]);
  expect(built.statementsFailed).toBe(0);
  const shapes = parameterShapes(built.ir!);
  const shape = shapes.find((entry) => entry.fields.some((field) => field.name === "next"));
  expect(shape, JSON.stringify(shapes)).toBeDefined();
  // Five fields down from the parameter, `Root` sits at depth 3 and both
  // paths reach `B` at depth 1.
  let level = fieldTypes(built.ir!, shape!);
  for (let index = 0; index < 5; index++) {
    const next = recordOfType(built.ir!, level.get("next")!);
    expect(next, `level ${String(index)}`).toBeDefined();
    level = fieldTypes(built.ir!, next!);
  }
  const second = recordOfType(built.ir!, level.get("second")!);
  expect(second).toBeDefined();
  const b = recordOfType(built.ir!, fieldTypes(built.ir!, second!).get("b")!);
  expect(b).toBeDefined();
  const a = recordOfType(built.ir!, fieldTypes(built.ir!, b!).get("a")!);
  expect(a).toBeDefined();
  expect(hasUndefinedArm(built.ir!, fieldTypes(built.ir!, a!).get("b")!)).toBe(true);
});

// A companion declaration types the parameter for callers, but a body that
// writes it needs checked-dynamic storage: a valid reassignment stores
// instead of throwing at the documented record slot.
test("a body-written companion parameter keeps checked-dynamic storage", async () => {
  const built = await build({
    "host.mjs": `/** @param {{ ready: boolean; legacy: number }} config */
export function open(config) {
  config = { ready: true };
  return config.ready
}
`,
    "host.d.mts": `export declare function open(config: { ready: boolean }): boolean;
`,
    "main.mjs": `import { open } from './host.mjs'
console.log(open({ ready: true }))
`,
  });
  expect(built.ok).toBe(true);
  expect(built.ir).not.toBeNull();
  expect(built.statementsFailed).toBe(0);
  expect(built.warnings).toEqual([]);
});
