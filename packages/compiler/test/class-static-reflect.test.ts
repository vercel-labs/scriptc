// The two decisions the class-statics lowering takes over the whole program rather than one
// file: which class values reflection mutates (lower-classes.ts reflectedClassTargets), and
// whether a JavaScript class field's computed key folds to a stable symbol
// (program.ts jsSymbolKeyedClassName). Both are asked from source alone, so these tests build a
// program with the compiler's own options (test/ts7/harness.ts) and ask directly.

import { join } from "node:path";
import { expect, test } from "vitest";
import * as ad from "../src/frontend/ts7/adapter.js";
import { reflectedClassTargets } from "../src/frontend/lowering/lower-classes.js";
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
