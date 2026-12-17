import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

type Lowered = { ok: true; mod: IrModule } | { ok: false; messages: string[] };

async function lower(source: string): Promise<Lowered> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-class-to-primitive-"));
  try {
    const entry = join(dir, "main.ts"),
      outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) return { ok: false, messages: result.diagnostics.map((d) => d.message) };
    return { ok: true, mod: deserializeModule(await readFile(outPath, "utf8")) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function lowerOk(source: string): Promise<IrModule> {
  const lowered = await lower(source);
  if (!lowered.ok) throw new Error(lowered.messages.join("\n"));
  return lowered.mod;
}

function expressions(fn: IrFunction): IrExpr[] {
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

function allExpressions(mod: IrModule): IrExpr[] {
  return mod.functions.flatMap(expressions);
}

/** The untyped conversion helpers a boxed instance registers: passing the
 * instance as the hook's `this` boxes it, so its class gains them. */
function isConversionHelper(fn: IrFunction): boolean {
  return fn.name.startsWith("%util.clsString") || fn.name.startsWith("%dyn.class.toPrimitive.");
}

/** The expressions of the program's own functions, without the helpers. */
function siteExpressions(mod: IrModule): IrExpr[] {
  return mod.functions.filter((fn) => !isConversionHelper(fn)).flatMap(expressions);
}

/** The getters whose answers the program calls as a function value: a
 * direct call by the getter's function name (`%A.get:toString`), a
 * virtual one by its class and member (`virtual Base.get:toString`). */
function calledGetters(mod: IrModule): string[] {
  const out: string[] = [];
  for (const e of siteExpressions(mod)) {
    if (e.kind !== "callValue") continue;
    if (e.callee.kind === "call") out.push(e.callee.callee);
    if (e.callee.kind === "virtualCall")
      out.push(`virtual ${e.callee.className}.${e.callee.method}`);
  }
  return out.sort();
}

function objectObjectLiterals(mod: IrModule): number {
  return allExpressions(mod).filter((e) => e.kind === "strLit" && e.value === "[object Object]")
    .length;
}

test("String, templates and + convert through a getter-defined toString", async () => {
  const mod = await lowerOk(`
class Label {
  get toString(): () => string {
    return () => "label";
  }
}
const label = new Label();
console.log(String(label), \`\${label}\`, label + "");
`);
  expect(calledGetters(mod)).toEqual([
    "%Label.get:toString",
    "%Label.get:toString",
    "%Label.get:toString",
  ]);
  expect(objectObjectLiterals(mod)).toBe(0);
});

test("unary plus, Number and + try a getter-defined valueOf first", async () => {
  const mod = await lowerOk(`
class Amount {
  get valueOf(): () => number {
    return () => 7;
  }
}
const amount = new Amount();
console.log(+amount, Number(amount), amount + "");
`);
  expect(calledGetters(mod)).toEqual([
    "%Amount.get:valueOf",
    "%Amount.get:valueOf",
    "%Amount.get:valueOf",
  ]);
  // The string hint skips valueOf; nothing here asks for it.
  expect(objectObjectLiterals(mod)).toBe(0);
});

test("a getter-defined Symbol.toPrimitive receives the hint", async () => {
  const mod = await lowerOk(`
class Hinted {
  get [Symbol.toPrimitive](): (hint: string) => string | number {
    return (hint) => (hint === "number" ? 1 : hint);
  }
}
const hinted = new Hinted();
console.log(String(hinted), hinted + "", +hinted);
`);
  const hints = siteExpressions(mod)
    .filter((e) => e.kind === "callValue")
    .map((e) => {
      const arg = e.kind === "callValue" ? e.args[0] : undefined;
      return arg?.kind === "strLit" ? arg.value : "?";
    })
    .sort();
  expect(hints).toEqual(["default", "number", "string"]);
});

test("a subclass getter shadows the conversion of its base", async () => {
  const mod = await lowerOk(`
class Base {
  get toString(): () => string {
    return () => "base";
  }
}
class Derived extends Base {
  override get toString(): () => string {
    return () => "derived";
  }
}
const items: Base[] = [new Base(), new Derived()];
for (const item of items) console.log(String(item));
`);
  expect(calledGetters(mod)).toEqual(["virtual Base.get:toString"]);
  expect(objectObjectLiterals(mod)).toBe(0);
});

test("untyped conversions register a getter-defined conversion through its function", async () => {
  const mod = await lowerOk(`
class Label {
  get toString(): () => string {
    return () => "label";
  }
}
class Hinted {
  get [Symbol.toPrimitive](): (hint: string) => string {
    return (hint) => hint;
  }
}
class Unset {
  set toString(v: () => string) {}
}
const values: unknown[] = [new Label(), new Hinted(), new Unset()];
for (const value of values) console.log(String(value));
`);
  const keys = allExpressions(mod)
    .filter((e) => e.kind === "libCall" && e.fn === "dyn.registerClassToString")
    .map((e) => {
      const key = e.kind === "libCall" ? e.args[0] : undefined;
      return key?.kind === "strLit" ? key.value : "?";
    });
  expect(keys.some((key) => key.includes("Label"))).toBe(true);
  expect(keys.some((key) => key.includes("Hinted"))).toBe(true);
  // A setter without a getter reads undefined: the runtime's own
  // conversion answers it, so nothing registers.
  expect(keys.some((key) => key.includes("Unset"))).toBe(false);
  const helpers = mod.functions.filter((fn) => fn.name.startsWith("%util.clsString"));
  const getters = helpers.flatMap((fn) =>
    expressions(fn).flatMap((e) =>
      e.kind === "callValue" && e.callee.kind === "call" ? [e.callee.callee] : [],
    ),
  );
  expect(getters.sort()).toEqual(["%Hinted.get:sym:toPrimitive", "%Label.get:toString"]);
});

test.each([
  [
    "a setter without a getter",
    `class C { set toString(v: () => string) {} }
console.log(String(new C()));`,
    "a 'toString' accessor without a getter",
  ],
  [
    "a getter that may answer undefined",
    `class C {
  flag = false;
  get toString(): (() => string) | undefined {
    return this.flag ? () => "x" : undefined;
  }
}
console.log(String(new C()));`,
    "a 'toString' getter that does not always return a function",
  ],
  [
    "a getter whose function needs an argument",
    `class C { get toString(): (n: number) => string { return (n) => "x" + n; } }
console.log(String(new C()));`,
    "a 'toString' getter whose function takes parameters the conversion does not pass",
  ],
  [
    "a getter whose function answers an object",
    `class C { get valueOf(): () => object { return () => ({}); } }
console.log(+new C());`,
    "a 'valueOf' getter whose function can return an object",
  ],
  [
    "a Symbol.toPrimitive setter without a getter",
    `class C { set [Symbol.toPrimitive](v: (hint: string) => string) {} }
console.log(String(new C()));`,
    "a [Symbol.toPrimitive] accessor without a getter",
  ],
])("refuses %s by name", async (_name, source, reason) => {
  const lowered = await lower(source);
  expect(lowered.ok).toBe(false);
  const messages = lowered.ok ? [] : lowered.messages;
  expect(messages).toContainEqual(
    `conversions of 'C' instances to primitives (the class has ${reason}) are not supported yet`,
  );
});

/** The getter-answered function calls: each `callValue` whose callee
 * reads a conversion getter, with the receiver it passes as `this`. */
function hookCalls(fn: IrFunction): Extract<IrExpr, { kind: "callValue" }>[] {
  return expressions(fn).flatMap((e) =>
    e.kind === "callValue" &&
    (e.callee.kind === "call" || e.callee.kind === "virtualCall") &&
    /\.get:(toString|valueOf|sym:toPrimitive)$/.test(
      e.callee.kind === "call" ? e.callee.callee : e.callee.method,
    )
      ? [e]
      : [],
  );
}

/** An expression with its source locations dropped, to compare shapes. */
function shape(e: IrExpr | undefined): string {
  return JSON.stringify(e, (key, value: unknown) => (key === "loc" ? undefined : value));
}

test("the function a getter answers is called with the instance as `this`", async () => {
  const mod = await lowerOk(`
class Named {
  name = "a";
  get toString(): (this: Named) => string {
    return function (this: Named) {
      return this.name;
    };
  }
}
class Valued {
  v = 3;
  get valueOf(): (this: Valued) => number {
    return function (this: Valued) {
      return this.v;
    };
  }
}
class Hinted {
  tag = "h";
  get [Symbol.toPrimitive](): (this: Hinted, hint: string) => string {
    return function (this: Hinted, hint: string) {
      return this.tag + hint;
    };
  }
}
const named = new Named(), valued = new Valued(), hinted = new Hinted();
console.log(String(named), +valued, \`\${hinted}\`);
const untyped: unknown[] = [named, hinted];
for (const value of untyped) console.log(String(value));
const loose: any[] = [valued, named, hinted];
for (const value of loose) console.log(+value, value + "");
`);
  const typed: string[] = [];
  const untyped: string[] = [];
  for (const fn of mod.functions) {
    for (const call of hookCalls(fn)) {
      // Call(func, O): an omitted receiver would make `this` undefined.
      expect(call.receiver, fn.name).toBeDefined();
      const receiver = call.receiver!;
      if (fn.name.startsWith("%dyn.class.toPrimitive.")) {
        // The untyped arm passes the boxed value it checked.
        expect(receiver).toMatchObject({ kind: "varRef", localId: "p.0" });
        untyped.push(fn.name);
        continue;
      }
      // Elsewhere the receiver is the instance the getter ran on, boxed.
      expect(call.callee.kind).toBe("call");
      const instance = call.callee.kind === "call" ? call.callee.args[0] : undefined;
      expect(receiver.kind).toBe("dynFrom");
      expect(shape(receiver.kind === "dynFrom" ? receiver.value : receiver)).toBe(shape(instance));
      typed.push(fn.name);
    }
  }
  expect(typed.length).toBeGreaterThanOrEqual(3);
  expect(untyped.length).toBeGreaterThan(0);
  expect(typed.some((name) => name.startsWith("%util.clsString"))).toBe(true);
});

test("a getter-defined conversion holds the instance it reads for the hook's `this`", async () => {
  // ToPrimitive reads the operand once and calls the function the getter
  // answered on that object. A getter may write the variable or field the
  // operand came from, so reading it again after the getter ran would pass
  // whatever the getter stored there instead of the object it read.
  const mod = await lowerOk(`
class Named {
  label: string;
  constructor(label: string) {
    this.label = label;
  }
  get toString(): (this: Named) => string {
    return function (this: Named) {
      return this.label;
    };
  }
}
let current = new Named("a");
const held = { item: new Named("b") };
console.log(String(current), \`\${held.item}\`, current + "");
`);
  const calls = mod.functions.filter((fn) => !isConversionHelper(fn)).flatMap(hookCalls);
  expect(calls).toHaveLength(3);
  // The record field the operand came from is read once, not once per read
  // of the instance.
  expect(
    siteExpressions(mod).filter((e) => e.kind === "recordGet" && e.field === "item"),
  ).toHaveLength(1);
  for (const call of calls) {
    expect(call.callee.kind).toBe("call");
    const instance = call.callee.kind === "call" ? call.callee.args[0] : undefined;
    // The getter and the call both run on a hidden local holding one read.
    expect(instance?.kind).toBe("varRef");
    if (instance?.kind !== "varRef") continue;
    expect(instance.localId).toMatch(/^%converted\./);
    expect(call.receiver?.kind).toBe("dynFrom");
    const boxed = call.receiver?.kind === "dynFrom" ? call.receiver.value : undefined;
    expect(shape(boxed)).toBe(shape(instance));
  }
});

test("a getter-defined conversion of a computed instance evaluates it once", async () => {
  const mod = await lowerOk(`
class Named {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  get toString(): (this: Named) => string {
    return function (this: Named) {
      return this.name;
    };
  }
}
function make(name: string): Named {
  return new Named(name);
}
console.log(String(make("b")));
`);
  const makes = allExpressions(mod).filter(
    (e) => e.kind === "call" && /(^|[.%])make$/.test(e.callee),
  );
  expect(makes).toHaveLength(1);
  const [call] = mod.functions.flatMap(hookCalls);
  expect(call?.receiver).toBeDefined();
});
