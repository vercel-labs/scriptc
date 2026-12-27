/* Node's `%s` rule for an object is `hasBuiltInToString`: walk the prototype
 * chain to the owner of `toString` (or `Symbol.toPrimitive`), and take
 * `String(arg)` only when that owner is the program's, inspecting otherwise.
 * An Error with no override reaches `Error.prototype`, a built-in owner, so
 * it inspects; a `toString` a subclass declares above it is the program's
 * own and answers the conversion. These cases pin the lowering on both sides
 * of that boundary: the error dispatch `String(err)` already lowers to for an
 * override, and the depth-0 inspector for everything that keeps the built-in
 * owner. They lower only — the differential corpus runs the same rule. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

const PRELUDE = `import { format } from "node:util";\n`;

async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-format-s-error-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, PRELUDE + source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return deserializeModule(await readFile(join(dir, "main.ir.json"), "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function refusal(source: string): Promise<{ code: string; message: string }[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-format-s-error-fence-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, PRELUDE + source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return [];
    return result.diagnostics.map((item) => ({ code: item.code, message: item.message }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What `%init.0` calls: the lifted helpers and format conversions a `%s`
 * lowers to, or the program's own methods. A call names its callee, a
 * libCall its runtime function. */
function initTargets(module: IrModule): string[] {
  const init = module.functions.find((fn) => fn.name === "%init.0");
  expect(init).toBeDefined();
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.kind === "call" && typeof record.callee === "string") found.push(record.callee);
    if (record.kind === "libCall" && typeof record.fn === "string") found.push(record.fn);
    for (const value of Object.values(record)) visit(value);
  };
  visit(init?.body);
  return found;
}

/** The lifted inspect conversions (`%util.insp…`, or an inline `insp.*`
 * libCall) a `%s` site builds its depth-0 answer from. */
function inspects(targets: string[]): boolean {
  return targets.some((target) => target.startsWith("%util.insp") || target.startsWith("insp."));
}

const ERROR_OVERRIDE = `
class CustomError extends Error {
  override toString(): string {
    return "CUSTOM_ERROR";
  }
}
`;

test("a %s of an Error subclass that declares toString runs the override", async () => {
  const targets = initTargets(
    await lower(`${ERROR_OVERRIDE}console.log(format("%s", new CustomError("boom")));`),
  );
  // String(err) and `${err}` lower to the same dispatch, which selects the
  // subclass's own toString at run time.
  expect(targets).toContain("%error.toString.virtual");
  expect(inspects(targets)).toBe(false);
});

test("an inherited toString converts like a declared one", async () => {
  const targets = initTargets(
    await lower(`${ERROR_OVERRIDE}
class Sub extends CustomError {}
console.log(format("%s", new Sub("boom")));`),
  );
  expect(targets).toContain("%error.toString.virtual");
});

test("console.log's own %s conversion agrees with util.format's", async () => {
  const targets = initTargets(
    await lower(`${ERROR_OVERRIDE}console.log("%s", new CustomError("boom"));`),
  );
  expect(targets).toContain("%error.toString.virtual");
  expect(inspects(targets)).toBe(false);
});

test("an Error subclass with no conversion keeps the built-in owner, so it inspects", async () => {
  const targets = initTargets(
    await lower(`class Quiet extends Error {}
console.log(format("%s", new Quiet("shh")));`),
  );
  // Error.prototype.toString is a built-in owner: Node inspects the error
  // (its stack), which is the depth-0 inspector and not the conversion.
  expect(inspects(targets)).toBe(true);
  expect(targets).not.toContain("%error.toString.virtual");
});

test("a builtin error class is the built-in owner too", async () => {
  const targets = initTargets(await lower(`console.log(format("%s", new TypeError("bad")));`));
  expect(targets).toContain("insp.error");
  expect(targets).not.toContain("%error.toString.virtual");
});

const TO_PRIMITIVE_REFUSAL = "util.format %s of an Error subclass that declares Symbol.toPrimitive";

/** Every diagnostic is the named Symbol.toPrimitive refusal. */
async function expectToPrimitiveRefusal(source: string): Promise<void> {
  const diagnostics = await refusal(source);
  expect(diagnostics.length).toBeGreaterThan(0);
  for (const diagnostic of diagnostics) {
    expect(diagnostic.code).toBe("SC2020");
    expect(diagnostic.message).toContain(TO_PRIMITIVE_REFUSAL);
  }
}

test("an Error subclass that declares only Symbol.toPrimitive is refused, not inspected", async () => {
  // Node's hasBuiltInToString sees the hook and takes String(arg), which
  // calls it with hint "string". An error instance has no ToPrimitive
  // dispatch to lower to, and inspecting would print the stack instead, so
  // the site is refused by name.
  await expectToPrimitiveRefusal(`class Prim extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
console.log(format("%s", new Prim("boom")));`);
});

test("Symbol.toPrimitive wins over a toString the same class declares", async () => {
  // The hook is checked before the toString owner, so the toString
  // dispatch would print the wrong text.
  await expectToPrimitiveRefusal(`class Both extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return "prim:" + hint;
  }
  override toString(): string {
    return "BOTH";
  }
}
console.log(format("%s", new Both("boom")));`);
});

test("the hook is detected across the hierarchy, independently of toString", async () => {
  // A base declares the hook, a subclass the toString: Node still calls the
  // base's hook.
  await expectToPrimitiveRefusal(`class Base extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
class Child extends Base {
  override toString(): string {
    return "CHILD";
  }
}
console.log(format("%s", new Child("boom")));`);
  // A toString on the base and the hook on a subclass: a value of the base
  // type may be the subclass at run time.
  await expectToPrimitiveRefusal(`class Base extends Error {
  override toString(): string {
    return "BASE";
  }
}
class Child extends Base {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
const value: Base = Math.random() > 2 ? new Base("a") : new Child("b");
console.log(format("%s", value));`);
});

test("console.log's %s refuses the hook the same way", async () => {
  await expectToPrimitiveRefusal(`class Prim extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
console.log("%s", new Prim("boom"));`);
});

test("a union with an error arm that reaches Symbol.toPrimitive is refused by name", async () => {
  await expectToPrimitiveRefusal(`class Prim extends Error {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
class Plain {
  n = 1;
}
const value: Plain | Prim = Math.random() > 0.5 ? new Plain() : new Prim("x");
console.log(format("%s", value));`);
});

test("a plain class with both conversions still lowers through its hook", async () => {
  // The refusal is the error hierarchy's: a plain class keeps the
  // class-to-primitive path, which takes the hook first for hint "string".
  const targets = initTargets(
    await lower(`class Both {
  [Symbol.toPrimitive](hint: string): string {
    return "prim:" + hint;
  }
  toString(): string {
    return "BOTH";
  }
}
console.log(format("%s", new Both()));`),
  );
  expect(targets).toContain("%Both.sym:toPrimitive");
  expect(targets).not.toContain("%Both.toString");
});

test("a plain class still converts through its declared methods", async () => {
  // The boundary is the builtin error hierarchy, not classes in general: a
  // plain class keeps converting through toString and Symbol.toPrimitive.
  const viaToString = initTargets(
    await lower(`class Named {
  toString(): string {
    return "named";
  }
}
console.log(format("%s", new Named()));`),
  );
  expect(viaToString).toContain("%Named.toString");
  const viaToPrimitive = initTargets(
    await lower(`class Prim {
  [Symbol.toPrimitive](hint: string): string {
    return hint;
  }
}
console.log(format("%s", new Prim()));`),
  );
  expect(viaToPrimitive).toContain("%Prim.sym:toPrimitive");
});

test("a union with an error-class arm that declares toString is refused", async () => {
  // The arms convert differently at run time (String(arg) for the override,
  // inspect for the rest), so the site names the conversion to write instead.
  const diagnostics = await refusal(`${ERROR_OVERRIDE}
class Plain {
  n = 1;
}
const value: Plain | CustomError = Math.random() > 0.5 ? new Plain() : new CustomError("x");
console.log(format("%s", value));`);
  expect(diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: "SC2020",
        message: expect.stringContaining("a union with a class arm that declares toString"),
      }),
    ]),
  );
  // The same union with no override inspects each arm, as it always has:
  // the per-arm conversions sit in the format helper the site lifts.
  const targets = initTargets(
    await lower(`class Quiet extends Error {}
class Plain {
  n = 1;
}
const value: Plain | Quiet = Math.random() > 0.5 ? new Plain() : new Quiet("x");
console.log(format("%s", value));`),
  );
  expect(targets.some((target) => target.startsWith("%util.fmtv"))).toBe(true);
  expect(targets).not.toContain("%error.toString.virtual");
});
