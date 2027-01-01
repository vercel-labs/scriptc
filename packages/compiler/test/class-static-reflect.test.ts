// The two decisions the class-statics lowering takes over the whole program rather than one
// file: which class values reflection mutates (lower-classes.ts reflectedClassTargets), and
// whether a JavaScript class field's computed key folds to a stable symbol
// (program.ts jsSymbolKeyedClassName). Both are asked from source alone, so these tests build a
// program with the compiler's own options (test/ts7/harness.ts) and ask directly.

import { join } from "node:path";
import { expect, test } from "vitest";
import { jsSymbolKeyedClassName, takeJsSymbolKeyVerdicts } from "../src/frontend/program.js";
import {
  reflectedClassTargets,
  takeReflectedAliasLinks,
  takeReflectedAliasSteps,
} from "../src/frontend/lowering/lower-classes.js";
import * as ad from "../src/frontend/ts7/adapter.js";
import { buildTwoWorlds, type TwoWorlds } from "./ts7/harness.js";

/** A lowerer-shaped reader over a built program: the census reads the checker, the program's
 *  implementation sources, and the stdlib member test, and nothing else. */
function readerOver(world: TwoWorlds): any {
  return {
    program: {
      getImplementationSourceFiles: () => world.files.map((file) => world.p7.getSourceFile(file)),
    },
    checker: world.c7,
    // `Object.assign(...)` spells the global by name here, as the fixtures do.
    // The census reads the call's own syntax: a property access is never an
    // optional chain, and the global is the identifier the fixture spelled.
    chainBlocked: () => false,
    isStdlibGlobal: (node: any, name: string) => node?.text === name,
    stdlibGlobalMember: (access: any, name: string) =>
      access.expression?.text === name ? name : null,
    reflectedClassTargets: null,
  };
}

/** The class declaration named `name` in a file of the built program. */
function classNode(world: TwoWorlds, file: string, name: string): any {
  const source = world.p7.getSourceFile(join(world.dir, file))!;
  let found: any = null;
  ad.walkPreorder(source, (node: any) => {
    if (found !== null) return "skip";
    if (ad.isClassDeclaration(node) && node.name?.text === name) found = node;
    return undefined;
  });
  if (found === null) throw new Error(`no class ${name} in ${file}`);
  return found;
}

/** Every computed property name in a file of the built program. */
function computedNames(world: TwoWorlds, file: string): any[] {
  const source = world.p7.getSourceFile(join(world.dir, file))!;
  const names: any[] = [];
  ad.walkPreorder(source, (node: any) => {
    if (ad.isComputedPropertyName(node)) names.push(node);
    return undefined;
  });
  return names;
}

test("a wrapper installed in another module marks the class it wraps", () => {
  const world = buildTwoWorlds({
    "a.ts": "export class A { static m(): number { return 1; } }\n",
    "b.ts": 'import { A } from "./a";\nObject.assign(A, { m(): number { return 2; } });\n',
  });
  try {
    const reader = readerOver(world);
    const targets = reflectedClassTargets(reader);
    const name = classNode(world, "a.ts", "A").name;
    // Whatever identity the checker keeps for the class value, the census holds it: the type of
    // the imported constructor or its symbol.
    const type = world.c7.getTypeAtLocation(name);
    const symbol = world.c7.getSymbolAtLocation(name);
    expect(targets.types.has(type) || targets.symbols.has(symbol!)).toBe(true);
  } finally {
    world.dispose();
  }
});

test("a program that reflects on nothing has an empty census", () => {
  const world = buildTwoWorlds({
    "a.ts": "export class A { static m(): number { return 1; } }\nA.m();\n",
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    expect(targets.types.size).toBe(0);
    expect(targets.symbols.size).toBe(0);
  } finally {
    world.dispose();
  }
});

test("a symbol key built from a long chain of consts folds once per declaration", () => {
  // Each const repeats the one before: 24 levels is 2^24 references for a fold that walks every
  // path, and 24 for one that remembers its answers.
  const lines: string[] = ['const k0 = "a";'];
  for (let i = 1; i <= 24; i++) lines.push(`const k${i} = k${i - 1} + k${i - 1};`);
  lines.push("class K { [Symbol.for(k24)] = 1; }");
  lines.push("const k = new K();");
  const world = buildTwoWorlds({ "chain.js": lines.join("\n") + "\n" });
  try {
    // The computed property name the diagnostic sits on.
    const names = computedNames(world, "chain.js");
    expect(names.length).toBe(1);
    const name = names[0];
    const started = Date.now();
    const folds = jsSymbolKeyedClassName(
      world.p7 as any,
      {
        code: 1166,
        fileName: join(world.dir, "chain.js"),
        pos: name!.pos,
        end: name!.end,
      } as any,
    );
    expect(folds).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  } finally {
    world.dispose();
  }
});

test("a string key and a non-constant symbol stay with tsc", () => {
  const world = buildTwoWorlds({
    "keys.js":
      [
        'const lit = "x";',
        "class S { [lit] = 1; }",
        "class N { [Symbol(Math.random())] = 1; }",
        "const k = new S(); const n = new N();",
      ].join("\n") + "\n",
  });
  try {
    const names = computedNames(world, "keys.js");
    const folds = names.map((name: any) =>
      jsSymbolKeyedClassName(
        world.p7 as any,
        {
          code: 1166,
          fileName: join(world.dir, "keys.js"),
          pos: name.pos,
          end: name.end,
        } as any,
      ),
    );
    expect(folds).toEqual([false, false]);
  } finally {
    world.dispose();
  }
});

test("a factory that answers a structural constructor marks the class it builds", () => {
  // `makeService(): new () => Service` names the class through its construct
  // signature, not by its symbol: the census has to resolve the constructor's
  // `prototype` member to the class, or the wrapper Object.assign installed is
  // bypassed by ordinary static calls.
  const world = buildTwoWorlds({
    "a.ts":
      "export class Service {\n  static check(): number { return 1; }\n}\n" +
      "export function makeService(): new () => Service {\n  return Service;\n}\n",
    "b.ts":
      'import { makeService } from "./a";\nObject.assign(makeService(), { check(): number { return 2; } });\n',
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    const name = classNode(world, "a.ts", "Service").name;
    const symbol = world.c7.getSymbolAtLocation(name);
    // Either the class value is named (its symbol, its type, or the class its
    // structural constructor builds), or the census could not name it and every
    // class keeps its live table.
    expect(
      targets.unjudged ||
        targets.symbols.has(symbol!) ||
        targets.types.has(world.c7.getTypeAtLocation(name)),
    ).toBe(true);
  } finally {
    world.dispose();
  }
});

test("a class-value target resolves each const-alias link once", () => {
  // Every alias in the chain is a target of its own: each chain walk re-visits
  // the links the walks above it resolved, so a census that walked a target's
  // whole chain costs N² links. Each link is walked once, however many targets
  // share it.
  const depth = 40;
  const lines = [
    "class Service {",
    "  static check(): number { return 1; }",
    "}",
    "const k0 = Service;",
  ];
  for (let level = 1; level <= depth; level++) lines.push(`const k${level} = k${level - 1};`);
  for (let level = 0; level <= depth; level++) lines.push(`Object.assign(k${level}, {});`);
  const world = buildTwoWorlds({ "alias.ts": lines.join("\n") + "\n" });
  try {
    takeReflectedAliasSteps();
    takeReflectedAliasLinks();
    reflectedClassTargets(readerOver(world));
    const links = takeReflectedAliasLinks();
    // One walk per alias, not one per (target, link) pair: every target walks
    // its own chain again, so the chain of 41 aliases is 861 links when each
    // target walks its whole chain.
    expect(links).toBeGreaterThan(0);
    expect(links).toBeLessThanOrEqual(depth * 2);
    // The checker resolves each link once too.
    expect(takeReflectedAliasSteps()).toBeLessThanOrEqual(depth * 2);
  } finally {
    world.dispose();
  }
});

test("a symbol-key verdict is computed once per field name", () => {
  const lines: string[] = [];
  for (let index = 0; index < 20; index++) lines.push(`class K${index} { [Symbol.for("k")] = 1; }`);
  lines.push("const k = new K0();");
  const world = buildTwoWorlds({ "verdicts.js": lines.join("\n") + "\n" });
  try {
    const names = computedNames(world, "verdicts.js");
    expect(names.length).toBe(20);
    takeJsSymbolKeyVerdicts();
    const ask = (name: any) =>
      jsSymbolKeyedClassName(
        world.p7 as any,
        {
          code: 1166,
          fileName: join(world.dir, "verdicts.js"),
          pos: name.pos,
          end: name.end,
        } as any,
      );
    for (const name of names) expect(ask(name)).toBe(true);
    expect(takeJsSymbolKeyVerdicts()).toBe(20);
    // A second diagnostic on the same field answers from the verdict already
    // worked out: the per-diagnostic walk is a lookup now.
    for (const name of names) ask(name);
    expect(takeJsSymbolKeyVerdicts()).toBe(0);
  } finally {
    world.dispose();
  }
});

test("a class a conditional or comma answer hands over is marked", () => {
  // The wrapper mutates whichever class the expression answers:
  // `Object.assign(flag ? A : B, { check })` wraps A or B, and
  // `Object.assign((log(), A), { check })` wraps A. A census that read only the
  // expression's own type marked neither, so their static calls stayed direct to
  // the collected method past the wrapper.
  const world = buildTwoWorlds({
    "a.ts":
      "export class A {\n  static check(): number { return 1; }\n}\n" +
      "export class B {\n  static check(): number { return 2; }\n}\n",
    "b.ts":
      'import { A, B } from "./a";\n' +
      "declare function log(): void;\n" +
      "const flag = Date.now() > 0;\n" +
      "Object.assign(flag ? A : B, { check(): number { return 3; } });\n" +
      "Object.assign((log(), A), { check(): number { return 4; } });\n",
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    for (const name of ["A", "B"]) {
      const symbol = world.c7.getSymbolAtLocation(classNode(world, "a.ts", name).name);
      expect(symbol, name).toBeDefined();
      expect(targets.symbols.has(symbol!) || targets.unjudged, name).toBe(true);
    }
  } finally {
    world.dispose();
  }
});

test("a reflection call spelled around the dot or in brackets is found", () => {
  // `Object . assign(...)`, `Object./* note */assign(...)` and
  // `Object["assign"](...)` are the same call. A discovery that tested the
  // file's text for `Object.assign` skipped the file, and the classes these
  // calls wrap stayed unmarked.
  const world = buildTwoWorlds({
    "a.ts":
      "export class Spaced {\n  static check(): number { return 1; }\n}\n" +
      "export class Commented {\n  static check(): number { return 2; }\n}\n" +
      "export class Bracketed {\n  static check(): number { return 3; }\n}\n",
    "b.ts":
      'import { Spaced, Commented, Bracketed } from "./a";\n' +
      "Object . assign(Spaced, { check(): number { return 4; } });\n" +
      "Object./* note */assign(Commented, { check(): number { return 5; } });\n" +
      'Object["assign"](Bracketed, { check(): number { return 6; } });\n',
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    for (const name of ["Spaced", "Commented", "Bracketed"]) {
      const symbol = world.c7.getSymbolAtLocation(classNode(world, "a.ts", name).name);
      expect(symbol, name).toBeDefined();
      expect(targets.symbols.has(symbol!) || targets.unjudged, name).toBe(true);
    }
  } finally {
    world.dispose();
  }
});

test("a named record answer does not pass for the class behind it", () => {
  // `new () => Shape` names the shape a value is built with, not the class that
  // builds it: `Shape` is an interface, and the class behind this constructor is
  // `Service`. Counting the record as the class value left the census believing
  // it had judged the target while `Service` stayed unmarked, so the wrapper
  // `Object.assign` installed on it was bypassed. A constructor whose signatures
  // name no class must leave the census unjudged, which keeps every class's live
  // table.
  const world = buildTwoWorlds({
    "a.ts":
      "export interface Shape {\n  check(): number;\n}\n" +
      "export class Service {\n  static check(): number { return 1; }\n}\n" +
      "export function makeService(): new () => Shape {\n  return Service as never;\n}\n",
    "b.ts":
      'import { makeService } from "./a";\nObject.assign(makeService(), { check(): number { return 2; } });\n',
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    const symbol = world.c7.getSymbolAtLocation(classNode(world, "a.ts", "Service").name);
    // Either the class is named, or the census could not name it and every class
    // keeps its live table. The record's own symbol is neither.
    expect(
      targets.unjudged ||
        targets.symbols.has(symbol!) ||
        targets.types.has(world.c7.getTypeAtLocation(classNode(world, "a.ts", "Service").name)),
    ).toBe(true);
  } finally {
    world.dispose();
  }
});

test("a constructor's annotated prototype does not decide which class it builds", () => {
  // A constructor type may annotate `prototype` with anything — an unrelated
  // empty class here, which is how a hand-written constructor type usually
  // describes itself. The class it builds is the construct signature's return
  // type, the same answer the type mapping reads; a census that trusted the
  // annotation marked `Other` and left `Service` unmarked, and the wrapper
  // `Object.assign` installed on it was bypassed.
  const world = buildTwoWorlds({
    "a.ts":
      "export class Service {\n  static check(): number { return 1; }\n}\n" +
      "export class Other {}\n" +
      "export function makeService(): { new (): Service; prototype: Other } {\n  return Service as never;\n}\n",
    "b.ts":
      'import { makeService } from "./a";\nObject.assign(makeService(), { check(): number { return 2; } });\n',
  });
  try {
    const targets = reflectedClassTargets(readerOver(world));
    const symbol = world.c7.getSymbolAtLocation(classNode(world, "a.ts", "Service").name);
    expect(symbol).toBeDefined();
    expect(targets.symbols.has(symbol!)).toBe(true);
    expect(targets.unjudged).toBe(false);
  } finally {
    world.dispose();
  }
});
