/* §3.2 of results/designs/island-dynamic-subgraphs/SPEC.md, as a table:
 * which forms a computed import() specifier is bounded from, and the first
 * source that stops the forms it cannot bound. The analysis runs inside the
 * frontend, so the assertion is the diagnostic a build would report — no
 * codegen, no runtime.
 *
 * The Worker-entry slice (wave2 §4.2) shares this bounder, so it is checked
 * the same way: a `new Worker(<computed entry>)` that the bounder clears
 * reports no SC2020, and one whose values name no compiled file keeps the
 * refusal. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { analyze } from "../index.js";
import * as ts from "./ts7/adapter.js";
import { fallbackDtsPath, fallbackModulePath } from "./dts-paths.js";
import { boundLoadValues, specifierBoundContextOf } from "./specifier-bounds.js";
import { Ts7Api } from "./ts7/rpc-api.js";
import { Ts7Host } from "./ts7/program-host.js";

const dir = mkdtempSync(join(tmpdir(), "scriptc-specifier-bounds-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;

/** Every SC1090 a build of `source` reports, minus the " is not supported
 * yet" suffix the message renderer appends. A bound form must report NONE of
 * them: a refusal for a different reason (a bounded value whose target does
 * not resolve) has to fail the test, not slip through a filter. */
function features(source: string): string[] {
  const entry = join(dir, `program${seq++}.ts`);
  writeFileSync(entry, source);
  return analyze(entry, { tier: "static-only" })
    .coverage.diagnostics.filter((d) => d.code === "SC1090")
    .map((d) => d.message.replace(/ (?:is|are) not supported yet$/, ""));
}

/** The "<why>" of each specifier-bounding refusal, with the "at <file>:<line>:
 * " prefix removed, sorted so the assertion does not pin lowering order. */
function unboundedWhys(source: string): string[] {
  return features(source)
    .filter((feature) => feature.startsWith("dynamic import()"))
    .map((feature) => {
      const why = /\(at .*?:\d+: ([\s\S]*)\)$/.exec(feature);
      expect(why, feature).not.toBeNull();
      return `(${why![1]})`;
    })
    .sort();
}

let workerSeq = 0;

/** The SC2020 "this Worker entry point" refusals a build of `source`
 * reports; `source` is `main.ts` beside a `worker.ts` entry. */
function workerRefusals(source: string): string[] {
  const program = join(dir, `worker-${workerSeq++}`);
  mkdirSync(program, { recursive: true });
  writeFileSync(join(program, "worker.ts"), WORKER_SOURCE);
  const entry = join(program, "main.ts");
  writeFileSync(entry, source);
  return analyze(entry, { tier: "static-only" })
    .coverage.diagnostics.filter(
      (d) => d.code === "SC2020" && d.message.includes("Worker entry point"),
    )
    .map((d) => `${d.message} (${d.hint})`);
}

const WORKER_SOURCE = `import { parentPort } from "node:worker_threads";

parentPort!.postMessage(1);
`;

/** The bound the entry of `source`'s first `new Worker(...)` reads: its kind,
 * and the residual reason a partial or Top bound carries. `set` is a finite
 * set of values with no residual; `partial` keeps those values and the Top
 * the runtime selector's named-error arm answers. */
function workerEntryBound(source: string): { kind: string; why?: string } {
  const program = join(dir, `bound-${workerSeq++}`);
  mkdirSync(program, { recursive: true });
  const entry = join(program, "main.ts");
  writeFileSync(entry, source);
  const host = new Ts7Host((options) => new Ts7Api(options), { cwd: program });
  const workerTypes = fallbackModulePath("node:worker_threads");
  // The lib choice the compiler's own program uses (DEFAULT_OPTIONS in
  // program.ts): ES2025 and nothing from the DOM, so `URL` resolves to the
  // Node global the fallback declarations carry.
  const tsProgram = host.createProgram(
    [entry, fallbackDtsPath(), ...(workerTypes === null ? [] : [workerTypes])],
    {
      types: [],
      lib: [
        "lib.es2025.d.ts",
        "lib.esnext.disposable.d.ts",
        "lib.esnext.array.d.ts",
        "lib.esnext.error.d.ts",
      ],
    },
  );
  try {
    const file = tsProgram.getSourceFile(entry)!;
    let argument: ts.Expression | null = null;
    ts.walkPreorder(file, (node) => {
      if (argument !== null) return "stop";
      if (!ts.isNewExpression(node) || node.expression.getText() !== "Worker") return;
      const args = node.arguments?.nodes ?? [];
      if (args.length === 0) return;
      argument = args[0]!;
      return "stop";
    });
    expect(argument, "a new Worker(...) entry").not.toBeNull();
    const bound = boundLoadValues(specifierBoundContextOf(tsProgram), argument!);
    return bound.kind === "set" ? { kind: bound.kind } : { kind: bound.kind, why: bound.why };
  } finally {
    tsProgram.dispose();
    host.close();
  }
}

test("every §3.2 form B1 implements bounds to a finite set", () => {
  expect(
    features(`
const literal = "node:path";
const template = \`node:path\`;
let neverReassigned = "node:path";
const LEFT = "node:";
const RIGHT = "path";
const name = "path";
const flag = process.argv.length > 2;
const maybe = "node:path" as string | undefined;
function local(specifier: string): Promise<unknown> {
  return import(specifier);
}
function withDefault(specifier = "node:path"): Promise<unknown> {
  return import(specifier);
}
function computed(): string {
  return "node:path";
}
async function main(): Promise<void> {
  await import("node:path");
  await import(template);
  await import(literal);
  await import(neverReassigned);
  await import(LEFT + RIGHT);
  await import(\`node:\${name}\`);
  await import(flag ? "node:path" : "node:os");
  await import(maybe ?? "node:os");
  await import(maybe || "node:path");
  await local("node:path");
  await local(flag ? "node:os" : "node:path");
  await withDefault();
  await import(computed());
}
void main();
export {};
`),
  ).toEqual([]);
});

test("the whitelisted String methods fold a bounded receiver and arguments", () => {
  expect(
    features(`
const NAME = "PATH";
const spaced = " node:os ".trim();
async function main(): Promise<void> {
  await import("node:" + NAME.toLowerCase());
  await import("NODE:PATH".toUpperCase().toLowerCase());
  await import("node:PATH".replace("PATH", "path"));
  await import("node:pa_th".replaceAll("_", ""));
  await import("node_os".replace(/node_/, "node:"));
  await import(spaced);
  await import("node:os-extra".slice(0, 7));
  await import("node:os-extra".slice(0, -6));
  await import("node:".concat("os"));
  await import("node:".concat(NAME.toLowerCase()));
}
void main();
export {};
`),
  ).toEqual([]);
});

test("a String call the fold cannot evaluate names the source that stops it", () => {
  expect(
    unboundedWhys(`
const pad = process.env.SCRIPTC_PAD ?? "0";
async function main(): Promise<void> {
  await import("node:path".padEnd(9));
  await import("node:path".slice(process.argv.length));
  await import("node:path".replace(process.env.SCRIPTC_SPEC ?? "p", "x"));
  await import("node:path".concat(pad));
}
void main();
export {};
`),
  ).toEqual([
    "(a value read from `process.env`)",
    "(the result of `padEnd(...)`)",
    "(the result of `replace(...)`)",
    "(the result of `slice(...)`)",
  ]);
});

test("every unbounded form names the first source that stops it", () => {
  expect(
    unboundedWhys(`
const fromArgv = process.argv[2] ?? "node:path";
let reassigned = "node:path";
reassigned = "node:os";
export const load = (specifier: string): Promise<unknown> => import(specifier);
export async function run(specifier: string): Promise<void> {
  await import(specifier);
}
function computedUnbounded(): string {
  return process.env.SCRIPTC_SPEC!;
}
function exportedByClause(specifier: string): Promise<unknown> {
  return import(specifier);
}
export { exportedByClause };
function overwritten(specifier: string): Promise<unknown> {
  specifier = "node:os";
  return import(specifier);
}
function viaShorthand(specifier: string): Promise<unknown> {
  return import(specifier);
}
const table = { viaShorthand };
async function main(specifier: string): Promise<void> {
  await import(fromArgv);
  await import(reassigned);
  await import(computedUnbounded());
  await import(\`node:\${process.argv[2]}\`);
  await import(process.env.SCRIPTC_SPEC ?? "node:path");
  await import(process.env.SCRIPTC_SPEC || "node:path");
}
void load("node:path");
void run("node:path");
void main("node:path");
void exportedByClause("node:path");
void overwritten("node:path");
void viaShorthand("node:path");
void table.viaShorthand("node:os");
`),
  ).toEqual([
    "('reassigned', which is written after its declaration)",
    "('specifier', a parameter written in its function)",
    "(a parameter of the exported function 'exportedByClause')",
    "(a parameter of the exported function 'load')",
    "(a parameter of the exported function 'run')",
    "(a value read from `process.argv`)",
    "(a value read from `process.argv`)",
    "(a value read from `process.env`)",
    "(a value read from `process.env`)",
    "(a value read from `process.env`)",
    "(the function value 'viaShorthand', which is used other than as a direct call)",
  ]);
});

test("a computed Worker entry bounds through URL values and local returns", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

function entryName(typescript: boolean): string {
  return typescript ? "./worker.ts" : "./worker.js";
}

function start(specifier: string): Worker {
  return new Worker(new URL(specifier, import.meta.url), { workerData: 1 });
}

// A helper whose returned URL reads its own parameter: the parameter is
// bounded from the helper's call sites, so this is not a recursion.
function entryUrl(specifier: string): URL {
  return new URL(specifier, import.meta.url);
}

const flag = process.argv.length > 2;
export const worker = start(entryName(flag));
export const direct = new Worker(new URL(entryName(flag), import.meta.url));
export const helper = new Worker(entryUrl("./worker.ts"));
export const nested = new Worker(entryUrl(entryName(flag)));
`),
  ).toEqual([]);
});

test("a computed Worker entry bounds through a private zero-parameter method", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

class Pool {
  private getWorkerPath(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.getWorkerPath());
  }
}

export const pool = new Pool();
`),
  ).toEqual([]);
});

test("public, parameterized and escaping private methods keep the refusal", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

class Public {
  entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }
  start(): Worker {
    return new Worker(this.entry());
  }
}

class Parameterized {
  private entry(suffix: string): URL {
    return new URL("./worker.ts" + suffix, import.meta.url);
  }
  start(): Worker {
    return new Worker(this.entry(""));
  }
}

class Escaping {
  private entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }
  read = this.entry;
  start(): Worker {
    return new Worker(this.entry());
  }
}

export const fromPublic = new Public().start();
export const fromParameterized = new Parameterized().start();
export const fromEscaping = new Escaping().start();
`).length,
  ).toBe(3);
});

test("a replaced private method keeps the refusal through an element access", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

class Replaced {
  private entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }
  replace(): void {
    this["entry"] = () => new URL("./other.ts", import.meta.url);
  }
  start(): Worker {
    return new Worker(this.entry());
  }
}

export const replaced = new Replaced().start();
`).length,
  ).toBe(1);
});

test('a direct call through this["name"] still bounds the entry', () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

class Pool {
  private entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }
  start(): Worker {
    return new Worker(this["entry"]());
  }
}

export const pool = new Pool().start();
`),
  ).toEqual([]);
});

test("a return value that depends on itself keeps the refusal", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

// The function returns its own call.
function again(): URL {
  return again();
}

// One call site passes a value computed from the parameter it binds, so the
// call sites do not bound the parameter the returned URL reads.
function grow(specifier: string): URL {
  return specifier.length > 9 ? new URL(specifier, import.meta.url) : grow(specifier + "x");
}

export const first = new Worker(again());
export const second = new Worker(grow("./worker.ts"));
`).length,
  ).toBe(2);
});

test("a private method's returned values bound a computed Worker entry", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

// The issue's shape: a factory class whose entry path is a private method.
class Pool {
  private getWorkerPath(): URL {
    return new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.getWorkerPath(), { workerData: 1 });
  }
}

// A private #name method, read through a binding of the instance.
class Named {
  #entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    const pool = this;
    return new Worker(pool.#entry());
  }
}

// A private method whose return reads another one: each is bounded from its
// own returns, and neither is a recursion.
class Chain {
  #file(): string {
    return "./worker.ts";
  }

  #url(): URL {
    return new URL(this.#file(), import.meta.url);
  }

  start(): Worker {
    return new Worker(this.#url());
  }
}

export const pooled = new Pool().start();
export const named = new Named().start();
export const chained = new Chain().start();
`),
  ).toEqual([]);
});

test("a private method's returned values bound a computed import() specifier", () => {
  expect(
    features(`
class Loader {
  #moduleName(): string {
    return "node:path";
  }

  load(): Promise<unknown> {
    return import(this.#moduleName());
  }
}

void new Loader().load();
export {};
`),
  ).toEqual([]);
  // A \`private\` modifier is only a check: a bracket access can replace the
  // method, so its declared returns are a partial bound, which an import()
  // reads as Top.
  expect(
    unboundedWhys(`
class Loader {
  private moduleName(): string {
    return "node:path";
  }

  load(): Promise<unknown> {
    return import(this.moduleName());
  }
}

const loader = new Loader();
(loader as unknown as Record<string, () => string>)["moduleName"] = () => "node:os";
void loader.load();
export {};
`),
  ).toEqual(["(the method 'moduleName', which a bracket access can replace)"]);
});

test("a private method a bracket access can replace keeps the named-error residual", () => {
  // A `private` modifier is only a check, so a write to the method can arrive
  // from a place this analysis never reads: a bracket access on the instance
  // or the prototype, a computed key, or `Object.defineProperty`. The bound is
  // then a partial one — the declared values plus a Top residual — so the
  // Worker still compiles its bounded arm and any other value it is handed is
  // the named entry error, never a target the binary did not compile.
  const replaced = (write: string): string => `
import { Worker } from "node:worker_threads";

class Pool {
  private getWorkerPath(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.getWorkerPath());
  }
}

const pool = new Pool();
${write}
export const started = pool.start();
`;
  const writes = [
    `(pool as unknown as Record<string, () => URL>)["getWorkerPath"] = () => new URL("./other.ts", import.meta.url);`,
    `(pool as any).getWorkerPath = () => new URL("./other.ts", import.meta.url);`,
    `(pool as any)[process.argv[2]!] = () => new URL("./other.ts", import.meta.url);`,
    `Object.defineProperty(pool, "getWorkerPath", { value: () => new URL("./other.ts", import.meta.url) });`,
    `(Pool.prototype as any)["getWorkerPath"] = () => new URL("./other.ts", import.meta.url);`,
  ];
  for (const write of writes) {
    const source = replaced(write);
    // The build still compiles: the bounded arm is the declared one.
    expect(workerRefusals(source), write).toEqual([]);
    expect(workerEntryBound(source), write).toEqual({
      kind: "partial",
      why: "the method 'getWorkerPath', which a bracket access can replace",
    });
  }
  // A `#name` method is stored outside the property table, so a bracket access
  // writes a different property and cannot replace it: its bound is the whole
  // set, with no residual.
  expect(
    workerEntryBound(`
import { Worker } from "node:worker_threads";

class Pool {
  #getWorkerPath(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.#getWorkerPath());
  }
}

const pool = new Pool();
(pool as unknown as Record<string, () => URL>)["#getWorkerPath"] = () => new URL("./other.ts", import.meta.url);
export const started = pool.start();
`),
  ).toEqual({ kind: "set" });
});

test("a method the bounder cannot vouch for keeps the refusal", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

// A public method: its callers may be in another file.
class PublicMethod {
  entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.entry());
  }
}

// A private method with a parameter: its value depends on the argument.
class Parameterized {
  private entry(name: string): URL {
    return new URL(name, import.meta.url);
  }

  start(): Worker {
    return new Worker(this.entry("./worker.ts"));
  }
}

// A private method whose value escapes the class: the call below is direct,
// but the method also leaves the class as a value, where another call this
// scan cannot see may reach it.
class Escaping {
  private entry(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.entry());
  }

  pick(): () => URL {
    return this.entry;
  }
}

// A private method that reads state the bounder does not bound.
class Stateful {
  #path: string = process.argv[2] ?? "./worker.ts";

  #entry(): URL {
    return new URL(this.#path, import.meta.url);
  }

  start(): Worker {
    return new Worker(this.#entry());
  }
}

// A private method that returns its own call.
class Recursive {
  #entry(): URL {
    return this.#entry();
  }

  start(): Worker {
    return new Worker(this.#entry());
  }
}

export const publicMethod = new PublicMethod().start();
export const parameterized = new Parameterized().start();
export const escaping = new Escaping().start();
export const stateful = new Stateful().start();
export const recursive = new Recursive().start();
`).length,
  ).toBe(5);
});

test("a partial bound keeps the bounded arms and the Top residual", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

interface Options {
  workerUrl?: URL;
}

function defaultWorkerUrl(): URL {
  return new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);
}

export function launch(options: Options): Worker {
  return new Worker(options.workerUrl ?? defaultWorkerUrl());
}
`),
  ).toEqual([]);
});

test("a Worker entry with no bounded value keeps the refusal", () => {
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

export function launch(specifier: string): Worker {
  return new Worker(specifier);
}

export const fromArgv = new Worker(process.argv[2]!);

// A relative string resolves against the invocation's cwd in Node, so it
// fixes no compiled file: the site stays refused.
void launch;

export const relative = new Worker("./worker.ts");
`).length,
  ).toBe(3);
});

test("a concatenation's cap counts distinct values, and a spread argument is unbounded", () => {
  // 17 x 17 pairs with repeats: 273 distinct strings, over the cap. The
  // first 258 pairs hold only 243 of them, so a product cut short at a raw
  // pair count looked finite and lacked the rest.
  expect(
    unboundedWhys(`
const pick = process.argv.length * 8;
const head = pick === 0 ? "" : pick === 1 ? "a" : pick === 2 ? "aa" : pick === 3 ? "aaa" : pick === 4 ? "aaaa" : pick === 5 ? "aaaaa" : pick === 6 ? "aaaaaa" : pick === 7 ? "aaaaaaa" : pick === 8 ? "aaaaaaaa" : pick === 9 ? "aaaaaaaaa" : pick === 10 ? "aaaaaaaaaa" : pick === 11 ? "aaaaaaaaaaa" : pick === 12 ? "aaaaaaaaaaaa" : pick === 13 ? "aaaaaaaaaaaaa" : pick === 14 ? "aaaaaaaaaaaaaa" : pick === 15 ? "aaaaaaaaaaaaaaa" : "aaaaaaaaaaaaaaaa";
const tail = pick === 0 ? "" : pick === 1 ? "a" : pick === 2 ? "x0" : pick === 3 ? "x1" : pick === 4 ? "x2" : pick === 5 ? "x3" : pick === 6 ? "x4" : pick === 7 ? "x5" : pick === 8 ? "x6" : pick === 9 ? "x7" : pick === 10 ? "x8" : pick === 11 ? "x9" : pick === 12 ? "x10" : pick === 13 ? "x11" : pick === 14 ? "x12" : pick === 15 ? "x13" : "x14";
await import(head + tail);
export {};
`),
  ).toEqual(["(more than 256 possible values)"]);
  // A spread supplies any number of values: the parameter's value is not the
  // argument at its index, nor its default.
  expect(
    unboundedWhys(`
async function load(tag: string, spec: string = "node:os"): Promise<unknown> {
  return [tag, await import(spec)];
}
async function first(spec: string, tag: string): Promise<unknown> {
  return [tag, await import(spec)];
}
const pair: [string, string] = ["tag", "node:path"];
const rest: [string] = ["tag"];
void load(...pair);
void first("node:path", ...rest);
export {};
`),
  ).toEqual(["(a call of 'load' that spreads its arguments)"]);
});

/** A chain of `levels` links over `link(i)`, each reading the one before it
 * twice: without a memo per binding, bounding the last link walks 2^levels
 * paths. */
function doublingChain(levels: number, link: (i: number) => string): string {
  return Array.from({ length: levels }, (_, i) => link(i + 1)).join("\n");
}

test("a chain that reads its predecessor twice per level is bounded once per level", () => {
  const levels = 30;
  const started = performance.now();
  // Private methods, the finding's shape.
  expect(
    workerRefusals(`
import { Worker } from "node:worker_threads";

const flag = process.argv.length > 2;

class Pool {
  #m0(): string {
    return "./worker.ts";
  }
${doublingChain(levels, (i) => `  #m${i}(): string {\n    return flag ? this.#m${i - 1}() : this.#m${i - 1}();\n  }`)}

  start(): Worker {
    return new Worker(new URL(this.#m${levels}(), import.meta.url));
  }
}

export const pool = new Pool().start();
`),
  ).toEqual([]);
  // Module-local function returns, const bindings and parameters share the
  // walk.
  expect(
    features(`
const flag = process.argv.length > 2;
function f0(): string {
  return "node:path";
}
${doublingChain(levels, (i) => `function f${i}(): string {\n  return flag ? f${i - 1}() : f${i - 1}();\n}`)}
const c0 = "node:path";
${doublingChain(levels, (i) => `const c${i} = flag ? c${i - 1} : c${i - 1};`)}
function p0(spec: string): Promise<unknown> {
  return import(spec);
}
${doublingChain(levels, (i) => `function p${i}(spec: string): Promise<unknown> {\n  return flag ? p${i - 1}(spec) : p${i - 1}(spec);\n}`)}
async function main(): Promise<void> {
  await import(f${levels}());
  await import(c${levels});
  await p${levels}("node:path");
}
void main();
export {};
`),
  ).toEqual([]);
  // Unmemoized, the first chain alone is about a billion walks.
  expect(performance.now() - started).toBeLessThan(20_000);
});

test("a cyclic tangle that cannot be memoized runs out of steps and is unbounded", () => {
  // Each function reads the one before it twice, and the first reads the
  // last: every answer depends on a recursion cut, so none is cached and
  // the walk stops at its step budget instead of walking 2^30 paths.
  const levels = 30;
  const started = performance.now();
  expect(
    unboundedWhys(`
const flag = process.argv.length > 2;
function f0(): string {
  return flag ? "node:path" : f${levels}();
}
${doublingChain(levels, (i) => `function f${i}(): string {\n  return flag ? f${i - 1}() : f${i - 1}();\n}`)}
await import(f${levels}());
export {};
`),
  ).toEqual(["(an expression with too many sources to bound)"]);
  expect(performance.now() - started).toBeLessThan(20_000);
});

test("the memo tables leave every answer as an unmemoized walk gives it", () => {
  // Reading a binding twice in one site answers what reading it once does,
  // set or refusal: a cached answer never carries a recursion cut taken
  // while something else was in progress.
  const shapes: [string, string][] = [
    // A bounded return, const, parameter and private method.
    [`function f(): string { return flag ? "node:path" : "node:os"; }`, `f()`],
    [`const c = flag ? "node:path" : "node:os";`, `c`],
    [
      `class K { #m(): string { return flag ? "node:path" : "node:os"; } get(): string { return this.#m(); } }`,
      `new K().get()`,
    ],
    // Recursion: the answer depends on the cut, and stays a refusal.
    [`function again(): string { return flag ? "node:path" : again(); }`, `again()`],
    [
      `function a(): string { return flag ? "node:path" : b(); }\nfunction b(): string { return flag ? "node:os" : a(); }`,
      `a()`,
    ],
    // A partial bound reads as Top in an import(): its residual stays the reason.
    [
      `const maybe = process.argv[2];\nfunction x(): string { return maybe ?? y(); }\nfunction y(): string { return flag ? x() : "node:os"; }`,
      `y()`,
    ],
  ];
  for (const [decls, expr] of shapes) {
    const program = (site: string): string =>
      `const flag = process.argv.length > 2;\n${decls}\nawait import(${site});\nexport {};\n`;
    const once = unboundedWhys(program(expr));
    expect(unboundedWhys(program(`flag ? ${expr} : ${expr}`)), decls).toEqual(once);
    expect(unboundedWhys(program(`(${expr}) || (${expr})`)), decls).toEqual(once);
  }
  expect(
    unboundedWhys(
      `const flag = process.argv.length > 2;\nfunction again(): string { return flag ? "node:path" : again(); }\nawait import(again());\nexport {};\n`,
    ),
  ).toEqual(["('again', which is recursive)"]);
});
