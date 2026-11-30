import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule, IrStmt } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

/** Lower one program to IR, with the project's tsconfig written beside it
 * (the legacy dialect is a tsconfig fact). */
async function lower(source: string, tsconfig: object | null = null): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-"));
  try {
    const entry = join(dir, "main.ts"),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    if (tsconfig !== null) await writeFile(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const legacyTsconfig = {
  compilerOptions: {
    target: "ES2022",
    strict: true,
    experimentalDecorators: true,
    module: "nodenext",
    moduleResolution: "nodenext",
  },
};

function initFunction(mod: IrModule): IrFunction {
  const init = mod.functions.find((fn) => fn.name === "%init.0");
  expect(init).toBeDefined();
  return init!;
}

function exprs(fn: IrFunction): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList(fn.body, {
    stmt: () => true,
    expr: (e) => {
      found.push(e);
      return true;
    },
  });
  return found;
}

function statements(fn: IrFunction): IrStmt[] {
  return fn.body;
}

/** The statement that stores the class's first static field initializer. */
function staticStore(fn: IrFunction, className: string): IrStmt | undefined {
  return statements(fn).find(
    (s) => s.kind === "assign" && s.localId.startsWith(`%g.s.${className}.`),
  );
}

test("a legacy method decorator runs after the static initializers, with a method descriptor", async () => {
  const source = [
    "function make(): (t: object, k: string, d: PropertyDescriptor) => void {",
    "  return (t: object, k: string, d: PropertyDescriptor): void => { console.log(k, d.value); };",
    "}",
    "class Widget {",
    "  static s = 1;",
    "  @make()",
    "  run(x: number): number { return x + 1; }",
    "}",
    "console.log(new Widget().run(1));",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const store = staticStore(init, "Widget");
  expect(store).toBeDefined();
  const expressions = exprs(init);
  const application = expressions.find((e) => e.kind === "dynCall" && e.calleeName === "decorator");
  expect(application).toBeDefined();
  // The static initializer's statement precedes the decoration statements.
  const storeAt = statements(init).indexOf(store!);
  const applicationStatement = statements(init).findIndex((s) => {
    let found = false;
    everyStmtList([s], {
      stmt: () => true,
      expr: (e) => {
        if (e === application) found = true;
        return true;
      },
    });
    return found;
  });
  expect(storeAt).toBeGreaterThanOrEqual(0);
  expect(applicationStatement).toBeGreaterThan(storeAt);
  // The descriptor is read from the prototype at decoration time, so a
  // replacement made before the decoration is what the decorators see.
  const descriptor = expressions.find(
    (e) => e.kind === "libCall" && e.fn === "dyn.getOwnPropertyDescriptor",
  );
  expect(descriptor).toBeDefined();
  // The final descriptor is defined on the prototype (the defineProperty
  // builtin may be lifted to a `%dyn.class.defineProperty` call).
  const defines = expressions.filter(
    (e) =>
      (e.kind === "libCall" && e.fn === "dyn.defineProperty") ||
      (e.kind === "call" && e.callee.startsWith("%dyn.class.defineProperty")),
  );
  expect(defines.length).toBeGreaterThan(0);
});

test("a legacy property decorator gets (target, key, undefined) and defines nothing", async () => {
  const source = [
    "function mark(): (t: object, k: string) => void {",
    "  return (t: object, k: string): void => { console.log(k); };",
    "}",
    "class Widget {",
    "  @mark()",
    "  name = 'w';",
    "}",
    "console.log(new Widget().name);",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const expressions = exprs(init);
  const application = expressions.find((e) => e.kind === "dynCall" && e.calleeName === "decorator");
  expect(application).toBeDefined();
  if (application?.kind !== "dynCall") throw new Error("expected a dynamic call");
  expect(application.args).toHaveLength(3);
  const defines = expressions.filter((e) => e.kind === "libCall" && e.fn === "dyn.defineProperty");
  expect(defines).toHaveLength(0);
});

test("constructor parameter decorators decorate a class with no class decorator", async () => {
  const source = [
    "function inject(): (t: object, k: string | symbol | undefined, i: number) => void {",
    "  return (t: object, k: string | symbol | undefined, i: number): void => { console.log(k, i); };",
    "}",
    "class Widget {",
    "  constructor(@inject() public dep: number) {}",
    "}",
    "console.log(new Widget(1).dep);",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const application = exprs(init).find((e) => e.kind === "dynCall" && e.calleeName === "decorator");
  expect(application).toBeDefined();
  if (application?.kind !== "dynCall") throw new Error("expected a dynamic call");
  // (class, undefined, index)
  expect(application.args).toHaveLength(3);
});

test("a class whose only decoration is a method decorator still runs it", async () => {
  const source = [
    "function make(): (t: object, k: string, d: PropertyDescriptor) => void {",
    "  return (t: object, k: string, d: PropertyDescriptor): void => { console.log(k); };",
    "}",
    "class Widget {",
    "  @make()",
    "  run(): number { return 1; }",
    "}",
    "console.log(new Widget().run());",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const application = exprs(init).find((e) => e.kind === "dynCall" && e.calleeName === "decorator");
  expect(application).toBeDefined();
});

test("a legacy class decorator applies after the static initializers", async () => {
  const source = [
    "function register(t: typeof Widget): void { console.log(t.name); }",
    "@register",
    "class Widget {",
    "  static s = (console.log('static'), 1);",
    "}",
    "console.log(Widget.s);",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const store = staticStore(init, "Widget");
  expect(store).toBeDefined();
  const storeAt = statements(init).indexOf(store!);
  const apply = statements(init).findIndex((s) => s.kind === "exprStmt");
  expect(storeAt).toBeGreaterThanOrEqual(0);
  expect(apply).toBeGreaterThan(storeAt);
});

test("legacy class decorator expressions evaluate after the static field, in source order", async () => {
  const source = [
    "function tag(t: typeof Widget): void { console.log(t.name); }",
    "function pick(): typeof tag { console.log('factory'); return tag; }",
    "@pick()",
    "class Widget {",
    "  static s = (console.log('static'), 1);",
    "}",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = initFunction(mod);
  const store = staticStore(init, "Widget");
  const expressions = exprs(init);
  const factory = expressions.find((e) => e.kind === "call" && e.callee === "pick");
  expect(factory).toBeDefined();
  const storeIndex = statements(init).indexOf(store!);
  const factoryStatement = statements(init).findIndex((s) => {
    let found = false;
    everyStmtList([s], {
      stmt: () => true,
      expr: (e) => {
        if (e === factory) found = true;
        return true;
      },
    });
    return found;
  });
  expect(factoryStatement).toBeGreaterThan(storeIndex);
});

test("a standard-decorator program still fenced member decorators", async () => {
  const source = [
    "function make(): (value: object, context: any) => void {",
    "  return (value: object, context: any): void => { console.log(typeof value, context); };",
    "}",
    "class Widget {",
    "  @make()",
    "  run(): number { return 1; }",
    "}",
    "",
  ].join("\n");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-fence-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("legacy method decorators on a base with a generic subclass are refused", async () => {
  const source = [
    "function guard(t: object, k: string, d: PropertyDescriptor): void {",
    "  d.value = function (this: unknown, x: number): number { return x; };",
    "}",
    "class Base {",
    "  @guard",
    "  m(x: number): number { return x; }",
    "}",
    "class Sub<T> extends Base {}",
    "console.log(new Sub<number>().m(1));",
    "",
  ].join("\n");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-generic-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(legacyTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function refusalCodes(source: string, tsconfig: object): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-refusal-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (result.ok) return [];
    return result.diagnostics.map((d) => d.code);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a parameter-only method decorator with a generic subclass is a diagnostic, not a crash", async () => {
  const source = [
    "function p(): (t: object, k: string | symbol | undefined, i: number) => void {",
    "  return (t: object, k: string | symbol | undefined, i: number): void => { console.log(i); };",
    "}",
    "class Base {",
    "  m(@p() x: number): number { return x; }",
    "}",
    "class Sub<T> extends Base {}",
    "console.log(new Sub<number>().m(1));",
    "",
  ].join("\n");
  expect(await refusalCodes(source, legacyTsconfig)).toContain("SC1090");
});

test("a constructor parameter decorator on a parameter property is refused with constructor-assigned fields", async () => {
  const source = [
    "function validate(t: object, k: string | symbol | undefined, i: number): void { console.log(i); }",
    "class C {",
    "  constructor(@validate public x: number) {}",
    "}",
    "console.log(new C(1).x);",
    "",
  ].join("\n");
  const assignTsconfig = {
    compilerOptions: { ...legacyTsconfig.compilerOptions, target: "ES2021" },
  };
  expect(await refusalCodes(source, assignTsconfig)).toContain("SC1090");
});

test("a dynamic legacy class decorator on a base with subclasses is refused", async () => {
  const source = [
    "type LegacyClassDecorator = <T>(target: T) => T | void;",
    "function injectable(): LegacyClassDecorator {",
    "  return <T>(target: T): T | void => { return undefined; };",
    "}",
    "@injectable()",
    "class Base {}",
    "class Sub extends Base {}",
    "console.log(new Sub() instanceof Base);",
    "",
  ].join("\n");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-dynamic-sub-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(legacyTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("class decorators on a factory-base class with static members are refused", async () => {
  const source = [
    'function makeBase() { return class { static base(): string { return "b"; } }; }',
    "function patch(target: any): void { (target as any).m = function (): number { return 2; }; }",
    "@patch",
    "class C extends makeBase() {",
    "  static m(): number { return 1; }",
    "}",
    "console.log(C.m());",
    "",
  ].join("\n");
  expect(await refusalCodes(source, legacyTsconfig)).toContain("SC1090");
});

test("legacy accessor decorators on a built-in error subclass are refused", async () => {
  const source = [
    "function guard(t: object, k: string, d: PropertyDescriptor): void {",
    '  d.get = function (this: unknown): string { return "guarded"; };',
    "}",
    "class E extends Error {",
    "  @guard",
    '  get info(): string { return "orig"; }',
    "}",
    "console.log(new E().info);",
    "",
  ].join("\n");
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-error-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(legacyTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("setter parameter decorators without a member decorator emit no decoration", async () => {
  const source = [
    "function p(): (t: object, k: string | symbol | undefined, i: number) => void {",
    "  return (t: object, k: string | symbol | undefined, i: number): void => { console.log(i); };",
    "}",
    "class C {",
    "  private v = 0;",
    "  set x(@p() value: number) { this.v = value; }",
    "  get x(): number { return this.v; }",
    "}",
    "const c = new C();",
    "c.x = 1;",
    "console.log(c.x);",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  const init = mod.functions.find((fn) => fn.name === "%init.0");
  const calls: string[] = [];
  if (init !== undefined)
    everyStmtList(init.body, {
      stmt: () => true,
      expr: (e) => {
        if (e.kind === "dynCall") calls.push(e.calleeName);
        return true;
      },
    });
  expect(calls.filter((name) => name === "decorator")).toHaveLength(0);
});

test("accessor decorators on a class crossing into a Node island are refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-island-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
    const dep = join(dir, "node_modules/islanddep");
    await mkdir(dep, { recursive: true });
    await writeFile(
      join(dep, "package.json"),
      JSON.stringify({ name: "islanddep", version: "1.0.0", type: "module", main: "index.js" }),
    );
    await writeFile(join(dep, "index.js"), "export function read(o) { return o.x; }\n");
    await writeFile(
      join(dir, "islanddep.d.ts"),
      'declare module "islanddep" { export function read(o: unknown): unknown; }\n',
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(legacyTsconfig));
    const entry = join(dir, "main.ts");
    await writeFile(
      entry,
      [
        'import { read } from "islanddep";',
        "function guard(t: object, k: string, d: PropertyDescriptor): void {",
        "  d.get = function (this: unknown): number { return 1; };",
        "}",
        "class C {",
        "  @guard",
        "  get x(): number { return 1; }",
        "}",
        "console.log(read(new C()));",
        "",
      ].join("\n"),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
      nodeIslands: { mode: "explicit", islands: ["islanddep"] },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    const refusal = result.diagnostics.find((d) => d.code === "SC1090");
    expect(refusal?.message).toContain("Node islands");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("accessor decorators on a class extending Date are refused", async () => {
  const source = [
    "function guard(t: object, k: string, d: PropertyDescriptor): void {",
    "  d.get = function (this: unknown): number { return 1; };",
    "}",
    "class D extends Date {",
    "  @guard",
    "  get stamp(): number { return super.getTime(); }",
    "}",
    "console.log(new D(0).stamp);",
    "",
  ].join("\n");
  expect(await refusalCodes(source, legacyTsconfig)).toContain("SC1090");
});

test("an island crossing through a base slot with a decorated descendant is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-island-descendant-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
    const dep = join(dir, "node_modules/isle");
    await mkdir(dep, { recursive: true });
    await writeFile(
      join(dep, "package.json"),
      JSON.stringify({ name: "isle", version: "1.0.0", type: "module", main: "index.js" }),
    );
    await writeFile(join(dep, "index.js"), "export function poke(o, v) { o.x = v; return o.x; }\n");
    await writeFile(
      join(dep, "index.d.ts"),
      "export declare function poke(o: { x: number }, v: number): number;\n",
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(legacyTsconfig));
    const entry = join(dir, "main.ts");
    await writeFile(
      entry,
      [
        'import { poke } from "isle";',
        "function check(t: object, k: string, d: PropertyDescriptor): void {",
        "  d.set = function (this: unknown, value: number): void { console.log(value); };",
        "}",
        "class Base {",
        "  v = 0;",
        "  set x(value: number) { this.v = value; }",
        "  get x(): number { return this.v; }",
        "}",
        "class Sub extends Base {",
        "  @check",
        "  override set x(value: number) { super.x = value; }",
        "  override get x(): number { return super.x; }",
        "}",
        "const asBase: Base = new Sub();",
        "poke(asBase, -5);",
        "",
      ].join("\n"),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
      nodeIslands: { mode: "explicit", islands: ["isle"] },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    const refusal = result.diagnostics.find((d) => d.code === "SC1090");
    expect(refusal?.message).toContain("static class");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("constructor parameter decorators on a function-local class are refused", async () => {
  const source = [
    "function dec(t: object, k: string | symbol | undefined, i: number): void { console.log(i); }",
    "function make() {",
    "  class Local {",
    "    constructor(@dec public x: number) {}",
    "  }",
    "  return Local;",
    "}",
    "new (make())(1);",
    "",
  ].join("\n");
  expect(await refusalCodes(source, legacyTsconfig)).toContain("SC1090");
});

const metadataTsconfig = {
  compilerOptions: { ...legacyTsconfig.compilerOptions, emitDecoratorMetadata: true },
};

/** The `design:*` keys of the `Reflect.metadata(k, v)` values the lowering
 * emitted, in evaluation order. */
function metadataKeys(init: IrFunction): string[] {
  const keys: string[] = [];
  for (const e of exprs(init)) {
    if (e.kind !== "dynCall" || e.calleeName !== "Reflect.metadata") continue;
    // The key crosses into the checked-dynamic tree (dynFrom around the
    // string literal).
    let key: IrExpr = e.args[0]!;
    while (key.kind === "dynFrom") key = key.value;
    if (key.kind === "strLit") keys.push(key.value);
  }
  return keys;
}

test("design-type metadata evaluates after the parameter decorators and applies first", async () => {
  const source = [
    "class Dep {}",
    "function dec(..._a: any[]): any { return undefined; }",
    "function pdec(..._a: any[]): any { return undefined; }",
    "class Box {",
    "  @dec",
    "  run(@pdec x: Dep): Dep { return x; }",
    "}",
    "console.log(new Box().run(new Dep()) instanceof Dep);",
    "",
  ].join("\n");
  const mod = await lower(source, metadataTsconfig);
  const init = initFunction(mod);
  const stmts = statements(init);
  expect(metadataKeys(init)).toEqual(["design:type", "design:paramtypes", "design:returntype"]);
  // tsc's array order is [member decorators, __param entries, __metadata
  // entries]: the metadata values evaluate last...
  const firstMetadata = stmts.findIndex(
    (s) => s.kind === "varDecl" && s.localId.startsWith("legacymeta"),
  );
  const lastParameter = stmts.reduce(
    (last, s, i) => (s.kind === "varDecl" && s.localId.startsWith("legacyparam") ? i : last),
    -1,
  );
  expect(lastParameter).toBeGreaterThanOrEqual(0);
  expect(firstMetadata).toBeGreaterThan(lastParameter);
  // ...and apply before the parameter decorators.
  const metadataApplication = stmts.findIndex(
    (s) =>
      s.kind === "varDecl" &&
      s.localId.startsWith("legacyres") &&
      JSON.stringify(s.init).includes("legacymeta"),
  );
  const parameterApplication = stmts.findIndex(
    (s) =>
      s.kind === "exprStmt" &&
      JSON.stringify(s.expr).includes('"legacymeta"') === false &&
      JSON.stringify(s.expr).includes('"decorator"') === true &&
      JSON.stringify(s.expr).includes('"numLit"') === true,
  );
  expect(metadataApplication).toBeGreaterThanOrEqual(0);
  expect(parameterApplication).toBeGreaterThan(metadataApplication);
});

test("a decorated class's constructor parameters serialize as design:paramtypes", async () => {
  const source = [
    "class Dep {}",
    "function make(): (target: any) => any {",
    "  return (target: any): any => { return undefined; };",
    "}",
    "@make()",
    "class Service { constructor(dep: Dep, ...rest: string[]) { void dep; void rest; } }",
    "console.log(new Service(new Dep()) instanceof Service);",
    "",
  ].join("\n");
  const mod = await lower(source, metadataTsconfig);
  const init = initFunction(mod);
  expect(metadataKeys(init)).toEqual(["design:paramtypes"]);
});

test("no design-type metadata exists without emitDecoratorMetadata", async () => {
  const source = [
    "class Dep {}",
    "function dec(..._a: any[]): any { return undefined; }",
    "class Box { @dec p: Dep = new Dep(); }",
    "console.log(new Box().p instanceof Dep);",
    "",
  ].join("\n");
  const mod = await lower(source, legacyTsconfig);
  expect(metadataKeys(initFunction(mod))).toEqual([]);
});

test("a design type naming a later class throws the temporal-dead-zone ReferenceError", async () => {
  const source = [
    "function dec(..._a: any[]): any { return undefined; }",
    "class Early { @dec late: Later = null as any; }",
    "class Later {}",
    "",
  ].join("\n");
  const mod = await lower(source, metadataTsconfig);
  const throws = exprs(initFunction(mod)).filter(
    (e): e is Extract<IrExpr, { kind: "libCall" }> =>
      e.kind === "libCall" && e.fn === "error.nodeThrow",
  );
  expect(throws).toHaveLength(1);
  const kind = throws[0]!.args[0]!;
  const message = throws[0]!.args[2]!;
  expect(kind.kind === "numLit" ? kind.value : -1).toBe(5);
  expect(message.kind === "strLit" ? message.value : "").toBe(
    "Cannot access 'Later' before initialization",
  );
});

test("a design type keeps a value import the file names only in the type position", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-import-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(join(dir, "dep.ts"), "export class Dep {}\n");
    await writeFile(
      entry,
      [
        'import { Dep } from "./dep.js";',
        "function dec(..._a: any[]): any { return undefined; }",
        "class Box { @dec dep!: Dep; }",
        "console.log(new Box() !== undefined);",
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(metadataTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
    // The dependency module is part of the program: its class value is what
    // the emitted design:type reads.
    expect(
      mod.functions.filter((fn) => fn.name.startsWith("%init.")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(initFunction(mod).body)).toContain('"classRef"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a decorated intersection annotation keeps its metadata-only class import", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-intersection-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(join(dir, "dep.ts"), "export class Dep {}\n");
    await writeFile(
      entry,
      [
        'import { Dep } from "./dep.js";',
        "function dec(..._a: any[]): any { return undefined; }",
        "class Box { @dec p!: Dep & unknown; }",
        "console.log(new Box() !== undefined);",
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(metadataTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
    // `unknown` is skipped in the intersection, so the design:type is the
    // imported class value: the dependency module and its initialization
    // stay in the program.
    expect(
      mod.functions.filter((fn) => fn.name.startsWith("%init.")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(initFunction(mod).body)).toContain('"classRef"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a namespace import used only by a decorated annotation is kept", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-ns-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(join(dir, "dep.ts"), "export class Dep {}\n");
    await writeFile(
      entry,
      [
        'import * as dep from "./dep.js";',
        "function dec(..._a: any[]): any { return undefined; }",
        "class Box { @dec p: dep.Dep = new dep.Dep(); }",
        "console.log(new Box().p instanceof dep.Dep);",
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(metadataTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
    // The dependency module stays in the program (the namespace import is a
    // value import), and design:type carries the imported class value.
    expect(
      mod.functions.filter((fn) => fn.name.startsWith("%init.")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(initFunction(mod).body)).toContain('"classRef"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a type-only imported class serializes as Function", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-typeonly-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(join(dir, "dep.ts"), "export class Dep {}\n");
    await writeFile(
      entry,
      [
        'import type { Dep } from "./dep.js";',
        "function dec(..._a: any[]): any { return undefined; }",
        "class Box { @dec p!: Dep; }",
        "console.log(new Box() !== undefined);",
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(metadataTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
    const body = JSON.stringify(initFunction(mod).body);
    expect(body).toContain('"Function"');
    expect(body).not.toContain('"classRef"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a class in a type-only namespace import serializes as Function", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-legacy-decorators-typeonly-ns-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(join(dir, "dep.ts"), "export class Dep {}\n");
    await writeFile(
      entry,
      [
        'import type * as dep from "./dep.js";',
        "function dec(..._a: any[]): any { return undefined; }",
        "class Box { @dec p!: dep.Dep; }",
        "console.log(new Box() !== undefined);",
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify(metadataTsconfig));
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    const mod = deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
    // The namespace import is type-only, so no namespace value exists at the
    // decoration site: tsc serializes the class as Function, not `dep.Dep`.
    const body = JSON.stringify(initFunction(mod).body);
    expect(body).toContain('"Function"');
    expect(body).not.toContain('"classRef"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
