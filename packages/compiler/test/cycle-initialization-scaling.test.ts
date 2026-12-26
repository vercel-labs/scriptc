/* Import-cycle analysis must cost time in proportion to the program.
 *
 * Three passes used to pay for every pair of unrelated things in a program:
 *
 * - A registry identity (`Symbol.for("x")`) is one symbol however many
 *   bindings name it. Every check for a flagged binding of the identity was
 *   attached to every class that folded the entry, so N cyclic bindings and N
 *   such classes held N² checks at the class statements. Each class checks the
 *   binding its own key spelled, which is the read the fold replaced.
 *
 * - The static symbol-key TDZ guard scanned the whole cycle-early-binding
 *   array to answer a question about one class. It answers from a set now, so
 *   the program's binding count no longer multiplies every folded key.
 *
 * - The inverted call graph walked each returned expression whole, nested
 *   function bodies included. A body nested in a return runs when its own
 *   function is called, not when the return happens, so it cannot forward the
 *   answer; walking it made the cost of a nest of depth D Θ(D²) for O(D)
 *   source. The tests count the work each pass does, not seconds, so they do
 *   not depend on the machine: doubling the source may not do much more than
 *   double the work, which holds for a linear cost and fails for a quadratic
 *   one. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { analyze, compile } from "../src/index.js";
import { takeCycleGuardQuestions } from "../src/frontend/lowering/symbol-fields.js";
import {
  takeCycleReturnAncestorSteps,
  takeCycleReturnWalk,
} from "../src/frontend/lowering/cycle-initialization.js";
import {
  takeSymbolBindingCopies,
  takeSymbolBindingScans,
} from "../src/frontend/lowering/lower-classes.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-cycle-scaling-")));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return dir;
}

/** The names every `module.tdzCheck` intrinsic in the program's IR reports. */
function tdzCheckNames(value: unknown, names: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) tdzCheckNames(item, names);
    return names;
  }
  if (value === null || typeof value !== "object") return names;
  const node = value as Record<string, unknown>;
  if (node["kind"] === "intrinsic" && node["name"] === "module.tdzCheck") {
    const args = node["args"];
    if (Array.isArray(args)) {
      const name = (args[1] as Record<string, unknown> | undefined)?.["value"];
      if (typeof name === "string") names.push(name);
    }
  }
  for (const child of Object.values(node)) tdzCheckNames(child, names);
  return names;
}

/** `classes` classes and `bindings` cyclic bindings that all name one registry
 * entry. a.ts evaluates before b.ts inside the cycle, so the bindings b.ts
 * declares are in their temporal dead zone at a.ts's class statements. */
function registryProgram(classes: number, bindings: number): Record<string, string> {
  const keys = Array.from({ length: bindings }, (_, i) => `K${i}`);
  const declarations = Array.from(
    { length: classes },
    (_, i) => `class C${i} {\n  [${keys[i % bindings]}] = "v";\n}`,
  ).join("\n\n");
  return {
    "main.ts": `import { start } from "./b.ts";\nconsole.log(start());\n`,
    "a.ts": `import { ${keys.join(", ")} } from "./b.ts";\n\n${declarations}\n\nexport function build(): string {\n  return new C0()[K0] as string;\n}\n`,
    "b.ts": `import { build } from "./a.ts";\n\n${keys
      .map((key) => `export const ${key} = Symbol.for("scaling.entry");`)
      .join("\n")}\n\nexport function start(): string {\n  return build() + K0.description;\n}\n`,
  };
}

async function registryChecks(classes: number, bindings: number): Promise<string[]> {
  const dir = await project(registryProgram(classes, bindings));
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(
      `program refused: ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
    );
  return tdzCheckNames(JSON.parse(await readFile(outPath, "utf8")));
}

test(
  "one registry entry: one check per class, however many bindings name it",
  { timeout: 240_000 },
  async () => {
    const short = await registryChecks(8, 8);
    const long = await registryChecks(16, 16);
    // Every class checks the binding its own key spelled, so the checks follow
    // the classes. Attaching every flagged binding of the entry to every class
    // instead held 64 checks here and 256 there: eight times the checks for
    // twice the classes and bindings.
    expect(short.length).toBeGreaterThanOrEqual(8);
    expect(long.length).toBeGreaterThan(short.length);
    expect(long.length - short.length).toBeLessThanOrEqual(short.length);
  },
);

/** `classes` classes whose symbol keys fold a static table, in a cycle with
 * `bindings` bindings that name one registry entry. */
function foldedKeyProgram(classes: number, bindings: number): Record<string, string> {
  const keys = Array.from({ length: bindings }, (_, i) => `K${i}`);
  const declarations = Array.from(
    { length: classes },
    (_, i) => `class C${i} {\n  [Table.Symbol.Name] = ${i};\n}`,
  ).join("\n\n");
  return {
    "main.ts": `import { start } from "./b.ts";\nconsole.log(start());\n`,
    "a.ts": `import { ${keys.join(", ")} } from "./b.ts";\n\nclass Table {\n  static readonly Symbol = {\n    Name: Symbol.for("scaling.folded"),\n  };\n}\n\n${declarations}\n\nexport function build(): number {\n  return new C0()[Table.Symbol.Name] as number;\n}\n`,
    "b.ts": `import { build } from "./a.ts";\n\n${keys
      .map((key) => `export const ${key} = Symbol.for("scaling.folded");`)
      .join(
        "\n",
      )}\n\nexport function start(): number {\n  return build() + (K0 === K0 ? 0 : 1);\n}\n`,
  };
}

/** The static symbol-key TDZ guard's questions while lowering the program. */
async function guardQuestions(classes: number, bindings: number): Promise<number> {
  const dir = await project(foldedKeyProgram(classes, bindings));
  takeCycleGuardQuestions();
  const { coverage } = analyze(join(dir, "main.ts"), {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeCycleGuardQuestions();
}

test(
  "a folded symbol key answers one question, whatever the cycle holds",
  { timeout: 240_000 },
  async () => {
    const few = await guardQuestions(12, 4);
    const many = await guardQuestions(12, 48);
    // The guard asks about the class binding the fold replaces: the same
    // classes ask the same questions when the cycle names the entry through
    // twelve times as many bindings. A scan of the bindings array made each
    // question cost every one of them.
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  },
);

/** A cycle whose reader is answered through a nest of `depth` returned
 * functions, each nested in the one above it. */
function nestedReturnProgram(depth: number): Record<string, string> {
  let body = "return readA();";
  for (let level = 0; level < depth; level++)
    body = `return { run: function (): unknown { ${body} } };`;
  return {
    "b.ts": `import { readA } from "./a.ts";\n\nexport function f0(): unknown {\n  ${body}\n}\n`,
    "a.ts": `import { f0 } from "./b.ts";\n\nexport var a: number = f0() as number;\n\nexport function readA(): number {\n  return a;\n}\n`,
    "main.ts": `import { a } from "./a.ts";\nconsole.log(a);\n`,
  };
}

/** The nodes the cycle-return widening walks for a nest of `depth` returns. */
async function returnWalk(depth: number): Promise<number> {
  const dir = await project(nestedReturnProgram(depth));
  takeCycleReturnWalk();
  const { coverage } = analyze(join(dir, "main.ts"), {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeCycleReturnWalk();
}

test(
  "a nested function body is not walked as part of the return above it",
  { timeout: 240_000 },
  async () => {
    const shallow = await returnWalk(40);
    const deep = await returnWalk(80);
    // Only the returned expression itself is walked. The nested functions are
    // anonymous, so the return that encloses them reaches them and they own no
    // edge of their own: the walk is the returned expression's nodes at every
    // depth, and the deeper nest costs no more than the shallow one. Walking
    // every nested body made the deep nest cost its depth again at every level
    // it is nested in.
    expect(shallow).toBeGreaterThan(0);
    expect(deep).toBeLessThanOrEqual(shallow);
  },
);

/** A cycle whose reader returns a nest of `depth` immediately-invoked closures,
 * every one of which answers the early binding before it yields to the level
 * below: each level's return reads the binding, so each level asks which named
 * function its answer reaches. */
function nestedReaderProgram(depth: number): Record<string, string> {
  let body = "return a;";
  for (let level = 0; level < depth; level++)
    body = `return (() => {\n    if (a) return a;\n    ${body}\n  })();`;
  return {
    "b.ts": `import { a } from "./a.ts";\n\nexport function touch(): number {\n  ${body}\n}\n`,
    "a.ts": `import { touch } from "./b.ts";\n\nexport var a: number = touch() as number;\n`,
    "main.ts": `import { a } from "./a.ts";\nconsole.log(a);\n`,
  };
}

/** The parent links the widening walks for a nest of `depth` readers. */
async function returnAncestorSteps(depth: number): Promise<number> {
  const dir = await project(nestedReaderProgram(depth));
  takeCycleReturnAncestorSteps();
  const { coverage } = analyze(join(dir, "main.ts"), {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeCycleReturnAncestorSteps();
}

test(
  "every level of an anonymous nest finds its named caller in one walk",
  { timeout: 240_000 },
  async () => {
    const shallow = await returnAncestorSteps(20);
    const deep = await returnAncestorSteps(40);
    // Each level asks for the named function its answer reaches, and the walk
    // fills every node it passes, so the deeper nest reads each parent link
    // once. Walking the chain per level cost the shallow nest about 1,050 links
    // and the deep one about 4,100.
    expect(shallow).toBeGreaterThan(0);
    expect(deep).toBeLessThanOrEqual(shallow * 2.6);
  },
);

/** A chain of `depth` subclasses of one class that declares a registry-keyed
 * field. None of them declares a symbol key of its own, so every one inherits
 * the base's binding list whole. */
function subclassChainProgram(depth: number): Record<string, string> {
  const lines: string[] = [
    `const key = Symbol.for("chain-key");`,
    `class Base {`,
    `  [key]: number = 0;`,
    `}`,
  ];
  for (let level = 1; level <= depth; level++)
    lines.push(`class Step${level} extends ${level === 1 ? "Base" : `Step${level - 1}`} {}`);
  lines.push(`const last = new Step${depth}();`, `console.log(last instanceof Base);`);
  return { "main.ts": `${lines.join("\n")}\n` };
}

/** One class whose fields are keyed by `fields` different bindings of one
 * registry identity: the dedupe that keeps its check list short. */
function sharedIdentityProgram(fields: number): Record<string, string> {
  const lines: string[] = [];
  const keys: string[] = [];
  for (let index = 0; index < fields; index++) {
    lines.push(`const key${index} = Symbol.for("shared-key");`);
    keys.push(`  [key${index}]: number = ${index};`);
  }
  lines.push(`class Table {`, ...keys, `}`);
  lines.push(`console.log(new Table() instanceof Table);`);
  return { "main.ts": `${lines.join("\n")}\n` };
}

async function classChainWork(depth: number): Promise<{ copies: number; scans: number }> {
  const dir = await project(subclassChainProgram(depth));
  takeSymbolBindingCopies();
  takeSymbolBindingScans();
  await compile(join(dir, "main.ts"), {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  return { copies: takeSymbolBindingCopies(), scans: takeSymbolBindingScans() };
}

test("a subclass that declares no symbol key shares its base's binding list", async () => {
  const shallow = await classChainWork(20);
  const deep = await classChainWork(60);
  // Copying each inherited list into every subclass made the deep chain copy
  // one entry per level above it; the lists are shared, so nothing is copied
  // at any depth.
  expect(shallow.copies).toBe(0);
  expect(deep.copies).toBe(0);
});

/** A base class whose symbol-keyed fields read `bindings` different bindings of
 * one registry identity, and `siblings` subclasses that each declare a field
 * keyed by a binding of their own. */
function siblingProgram(bindings: number, siblings: number): Record<string, string> {
  const keys = Array.from({ length: bindings }, (_, i) => `const k${i} = Symbol.for("sib-key");`);
  const fields = Array.from({ length: bindings }, (_, i) => `  [k${i}]: number = ${i};`);
  const subkeys = Array.from(
    { length: siblings },
    (_, i) => `const s${i} = Symbol.for("sib-key");`,
  );
  const subclasses = Array.from(
    { length: siblings },
    (_, i) => `class Sub${i} extends Base {\n  [s${i}]: number = ${i};\n}`,
  );
  return {
    "main.ts": [
      ...keys,
      ...subkeys,
      "class Base {",
      ...fields,
      "}",
      ...subclasses,
      `console.log(new Sub0() instanceof Base);`,
    ].join("\n"),
  };
}

test("a sibling subclass that adds a binding copies nothing of its base's list", async () => {
  const shared = await project(siblingProgram(40, 8));
  takeSymbolBindingCopies();
  await compile(join(shared, "main.ts"), {
    outDir: shared,
    outPath: join(shared, "main.ir.json"),
    outputKind: "ir",
  });
  const copies = takeSymbolBindingCopies();
  // Each sibling shares the base's 40 bindings and adds one of its own. The
  // copy-on-write list copied all 40 once per sibling.
  expect(copies).toBe(0);
});

test("the inherited binding dedupe answers from a Set, not a scan", async () => {
  const dir = await project(sharedIdentityProgram(40));
  takeSymbolBindingCopies();
  takeSymbolBindingScans();
  await compile(join(dir, "main.ts"), {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  // Scanning the identity's list per field made K fields cost K²/2 scans.
  expect(takeSymbolBindingScans()).toBe(0);
  expect(takeSymbolBindingCopies()).toBeLessThanOrEqual(40 * 40);
});
