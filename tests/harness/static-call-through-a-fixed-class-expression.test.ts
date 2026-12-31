/* A bundled module often binds a class expression once (`var Parent = class
 * Parent { … }`), and a subclass then overrides a static method. Calling that
 * method through the original binding is the original declaration: the binding
 * never holds the subclass, so there is no runtime class to decide anything
 * (#5473).
 *
 * The static-call fences used to fire on the mere existence of an override
 * below the receiver's class, which refused `Parent.test()` with SC1090 even
 * though the receiver can only BE `Parent`. They now also accept a receiver
 * whose binding is provably initialized with that class before any code that
 * could reach the call runs. The emitted call reads no receiver, so every
 * program where the call could still meet an uninitialized binding keeps the
 * fence: a `var` that is still `undefined` is Node's TypeError, a `let` or
 * `const` in its dead zone Node's ReferenceError.
 *
 * The proof belongs to the static-call fences alone. A `#private` static read
 * through the same binding keeps its own fence: during the class's own static
 * initialization the binding is still `undefined`, and Node's TypeError there
 * must not turn into the private field's value.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, type IrFunction } from "@scriptc/compiler";

interface Lowered {
  functions: readonly IrFunction[];
  /** Every SC1090 the program keeps, as `function: code` for a runtime
   * fence or `build: code message` for a build-time refusal. */
  fences: readonly string[];
}

/** Compiles `source` to IR and collects the SC1090 fences it keeps. */
async function lower(source: string, name = "main.mjs"): Promise<Lowered> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-fixed-class-value-"));
  const entry = join(outDir, name);
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  if (!result.ok) {
    const fences = result.diagnostics
      .filter((diag) => diag.code === "SC1090")
      .map((diag) => `build: ${diag.code} ${diag.message}`);
    if (fences.length === 0)
      throw new Error(result.diagnostics.map((diag) => `${diag.code}: ${diag.message}`).join("\n"));
    return { functions: [], fences };
  }
  const functions = (
    JSON.parse(readFileSync(result.artifact.path, "utf8")) as { functions: IrFunction[] }
  ).functions;
  const fences: string[] = [];
  for (const fn of functions) {
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      if (value === null || typeof value !== "object") return;
      const node = value as { kind?: string; code?: unknown };
      if (node.kind === "runtimeFence" && node.code === "SC1090") fences.push(`${fn.name}: SC1090`);
      for (const child of Object.values(node)) walk(child);
    };
    walk(fn.body);
  }
  return { functions, fences };
}

/** The pinned Node's answer for `source`, run as an ES module. */
function nodeStdout(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-fixed-class-value-node-"));
  const entry = join(dir, "main.mjs");
  writeFileSync(entry, source);
  return execFileSync(process.execPath, [entry], { encoding: "utf8" });
}

/** The callees `name` calls, one entry per call expression in its body. */
function calleesOf(functions: readonly IrFunction[], name: string): string[] {
  const found = functions.find((fn) => fn.name === name);
  expect(found, `the program has no function '${name}'`).toBeDefined();
  const callees: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as { kind?: string; callee?: unknown };
    if (node.kind === "call" && typeof node.callee === "string") callees.push(node.callee);
    for (const child of Object.values(node)) walk(child);
  };
  walk(found);
  return callees;
}

const OVERRIDDEN_STATIC = `var Parent = class Parent { static test() { return "base"; } };
var Child = class extends Parent { static test() { return "child"; } };
function read() { return Parent.test(); }
console.log(read(), Child.test());
`;

/** `source`'s `read` keeps the static-call fence. */
async function expectReadFenced(source: string): Promise<void> {
  const { fences } = await lower(source);
  expect(fences).toEqual([
    expect.stringMatching(/^read: SC1090$|calling the static member 'test' through a class value/),
  ]);
}

test("a call through a var-bound class expression answers that class's own method", async () => {
  expect(nodeStdout(OVERRIDDEN_STATIC)).toBe("base child\n");
  const { functions, fences } = await lower(OVERRIDDEN_STATIC);
  expect(fences).toEqual([]);
  expect(calleesOf(functions, "read")).toEqual([expect.stringMatching(/\.Parent\.static:test$/)]);
  // The subclass's own call still answers its own declaration.
  expect(calleesOf(functions, "%init.0")).toContainEqual(expect.stringMatching(/\.static:test$/));
});

test("a parenthesized class-expression initializer pins the same way", async () => {
  const { functions, fences } = await lower(
    OVERRIDDEN_STATIC.replace(
      'class Parent { static test() { return "base"; } };',
      '(class Parent { static test() { return "base"; } });',
    ),
  );
  expect(fences).toEqual([]);
  expect(calleesOf(functions, "read")).toEqual([expect.stringMatching(/\.Parent\.static:test$/)]);
});

test("a leading 'use strict' directive does not count as code that runs first", async () => {
  const source = `"use strict";\n${OVERRIDDEN_STATIC}`;
  expect(nodeStdout(source)).toBe("base child\n");
  const { functions, fences } = await lower(source);
  expect(fences).toEqual([]);
  expect(calleesOf(functions, "read")).toEqual([expect.stringMatching(/\.Parent\.static:test$/)]);
});

test("a class expression bound with const devirtualizes the same way", async () => {
  const { functions, fences } = await lower(
    `
const Base = class Base { static make(): string { return "base"; } };
class Sub extends Base { static make(): string { return "sub"; } }
function read(): string { return Base.make(); }
console.log(read(), Sub.make());
`,
    "main.ts",
  );
  expect(fences).toEqual([]);
  expect(calleesOf(functions, "read")).toEqual([expect.stringMatching(/\.Base\.static:make$/)]);
});

test("a reassigned class-value binding keeps the runtime-class fence", async () => {
  await expectReadFenced(
    OVERRIDDEN_STATIC.replace("function read()", "Parent = Child;\nfunction read()"),
  );
});

test("a call that can run before a var initializer keeps the fence", async () => {
  // The hoisted read runs while `Parent` is still `undefined`: Node's call
  // throws a TypeError instead of answering the class's method.
  const source = `try { console.log(read()); } catch (error) { console.log(error.name); }
${OVERRIDDEN_STATIC}`;
  expect(nodeStdout(source)).toBe("TypeError\nbase child\n");
  await expectReadFenced(source);
});

test("a call that can run in a const binding's dead zone keeps the fence", async () => {
  // `Parent` is a const in its dead zone when the hoisted read first runs:
  // Node throws a ReferenceError, which a direct call would lose.
  const source = `try { console.log(read()); } catch (error) { console.log(error.name); }
${OVERRIDDEN_STATIC.replace("var Parent", "const Parent")}`;
  expect(nodeStdout(source)).toBe("ReferenceError\nbase child\n");
  await expectReadFenced(source);
});

test("a call an earlier declarator of the same statement can reach keeps the fence", async () => {
  const source = `var early = (() => { try { return read(); } catch (error) { return error.name; } })(), Parent = class Parent { static test() { return "base"; } };
var Child = class extends Parent { static test() { return "child"; } };
function read() { return Parent.test(); }
console.log(early, read(), Child.test());
`;
  expect(nodeStdout(source)).toBe("TypeError base child\n");
  await expectReadFenced(source);
});

test("a call the class's own static initializer reaches keeps the fence", async () => {
  // The static field runs while the class expression is still being
  // evaluated, so `Parent` is still `undefined` there.
  const source = `var Parent = class Parent { static early = read(); static test() { return "base"; } };
var Child = class extends Parent { static test() { return "child"; } };
function read() { try { return Parent.test(); } catch (error) { return error.name; } }
console.log(Parent.early, read(), Child.test());
`;
  expect(nodeStdout(source)).toBe("TypeError base child\n");
  await expectReadFenced(source);
});

test("a #private static read through the binding keeps its fence during the initializer", async () => {
  // The static call proof does not reach the #private static path: while
  // `Impl`'s static initializer runs, `Parent` is still `undefined`, so
  // `Parent.#x` is Node's TypeError, not the field's value.
  const source = `var Parent = class Impl { static #x = 'base'; static early = this.probe(); static probe() { try { return Parent.#x; } catch (e) { return e.name; } } };
var Child = class extends Parent {};
console.log(Parent.early, Child.probe());
`;
  expect(nodeStdout(source)).toBe("TypeError base\n");
  const { fences } = await lower(source);
  expect(fences).toEqual([expect.stringMatching(/Impl\.static:probe: SC1090$/)]);
});
