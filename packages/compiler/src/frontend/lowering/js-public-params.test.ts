/* The record fields a companion declaration names for a JavaScript module's
 * parameters are collected once per declared type and depth
 * (js-public-params.ts). A declaration whose record types share one another
 * is a graph, not a tree: a level that names the next level several times
 * multiplies the paths through it at every level, so a collector that
 * materialized each path would expand a handful of types millions of ways.
 * The collection keeps the shape it finished for a type and depth, and
 * collects it again only where the answer depended on the types under way or
 * on a depth bound that cut the collection off, which is what a declared type
 * that contains itself needs.
 *
 * These tests drive the collector directly: the shapes it returns are what a
 * caller typed by the declaration supplies, before any of it is widened into
 * an implementation's parameter. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { PublicParamShape } from "../type-mapper.js";
import * as ts from "../ts7/adapter.js";
import { Ts7Api } from "../ts7/api.js";
import { Ts7Host } from "../ts7/program-host.js";
import { Ts7RpcClient } from "../ts7/rpc-client.js";
import { TS7_FILE_SYSTEM_CALLBACKS } from "../ts7/rpc-filesystem.js";
import { spawnTs7Wire } from "../ts7/rpc-process.js";
import { ts7TestServers } from "../ts7/test-servers.js";
import { jsPublicParamShapes, takeDeclaredShapeExpansions } from "./js-public-params.js";

const server = ts7TestServers().find((candidate) => candidate.ts71)!;

/** The shape one field names inside the value the shape describes. */
function field(shape: PublicParamShape, name: string): PublicParamShape {
  const info = shape.fields.get(name);
  if (info === undefined) throw new Error(`the shape names no field ${name}`);
  if (info.nested === null) throw new Error(`field ${name} names no shape`);
  return info.nested;
}

/** The shapes a companion declaration names for the module's exported
 * functions, and how many declared types collecting them expanded. */
async function collected(files: Record<string, string>): Promise<{
  shapes: readonly PublicParamShape[] | null;
  expansions: number;
}> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-js-public-params-"));
  const host = new Ts7Host(
    (options) =>
      new Ts7Api(
        new Ts7RpcClient(
          spawnTs7Wire(server.executable, [
            "--api",
            "--cwd",
            options.cwd,
            `--callbacks=${TS7_FILE_SYSTEM_CALLBACKS}`,
          ]),
        ),
        options.fs,
        options.collectTiming,
      ),
    { cwd: dir },
  );
  try {
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    const program = host.createProgram([join(dir, "host.mjs"), join(dir, "host.d.mts")], {
      strict: true,
      types: [],
      allowJs: true,
      checkJs: true,
      target: ts.ScriptTarget.ESNext,
    });
    const file = program.getSourceFile(join(dir, "host.mjs"))!;
    const declaration = program.getSourceFile(join(dir, "host.d.mts"))!;
    takeDeclaredShapeExpansions();
    const byFunction = jsPublicParamShapes(file, program.getTypeChecker(), declaration);
    const shapes = [...(byFunction?.values() ?? [])][0] ?? null;
    return { shapes, expansions: takeDeclaredShapeExpansions() };
  } finally {
    host.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** The implementation every test pairs with its declaration. */
const IMPLEMENTATION = `/** @param {{ ready: boolean }} config */
export function open(config) {
  return config.ready
}
`;

/** The record types of a shared graph: each level names the next level once
 * per `fanout`, so the paths through `levels` of them number `fanout` to the
 * `levels` power while the types themselves number `levels`. The deepest
 * level names primitives. */
function sharedLevels(levels: number, fanout: number): string {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const lines: string[] = [];
  for (let level = levels - 1; level >= 0; level--) {
    const next = level === levels - 1 ? "string" : `Level${String(level + 1)}`;
    const fields = names.slice(0, fanout).map((name) => `${name}: ${next}`);
    lines.push(`interface Level${String(level)} { ${fields.join("; ")} }`);
  }
  return lines.join("\n");
}

test("a shared record type graph is collected once per type and depth", async () => {
  const levels = 8;
  const fanout = 6;
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, fanout);
  const { shapes, expansions } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `${sharedLevels(levels, fanout)}
export declare function open(config: Level0): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  let level = shapes![0]!;
  for (let index = 0; index < levels - 1; index++) {
    // Every field of a level reaches the one shape of the next level, so the
    // graph is one shape per type however many paths reach it.
    const shared = field(level, names[0]!);
    for (const name of names.slice(1))
      expect(field(level, name), `level ${String(index)} field ${name}`).toBe(shared);
    level = shared;
  }
  // The deepest level guarantees its positions and no shape inside them.
  expect([...level.fields.keys()]).toEqual(names);
  for (const info of level.fields.values()) expect(info.nested).toBeNull();
  // Eight record types and one primitive, however many paths reach them.
  expect(expansions).toBeLessThanOrEqual(2 * levels);
});

/** The record types of a wide shared hub: a root that names `size` parents,
 * each of which names the same hub, which names `size` primitive fields. The
 * types number `size + 3`, the paths through them `size` squared. */
function sharedHub(size: number): string {
  const parents = Array.from(
    { length: size },
    (_, index) => `p${String(index)}: Parent${String(index)}`,
  );
  const leaves = Array.from({ length: size }, (_, index) => `l${String(index)}: string`);
  const lines = [
    `interface Root { ${parents.join("; ")} }`,
    `interface Hub { ${leaves.join("; ")} }`,
  ];
  for (let index = 0; index < size; index++)
    lines.push(`interface Parent${String(index)} { hub: Hub }`);
  return lines.join("\n");
}

test("a wide shared hub is collected once, not once per parent", async () => {
  const size = 512;
  const { shapes, expansions } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `${sharedHub(size)}
export declare function open(config: Root): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  const root = shapes![0]!;
  const hub = field(field(root, "p0"), "hub");
  for (let index = 1; index < size; index++)
    expect(field(field(root, `p${String(index)}`), "hub"), `parent ${String(index)}`).toBe(hub);
  expect([...hub.fields.keys()]).toEqual(
    Array.from({ length: size }, (_, index) => `l${String(index)}`),
  );
  // One root, `size` parents, the hub, and one primitive shape: every parent
  // answers with the hub's one shape, so the collection records no type per
  // parent and its work stays linear in the types.
  expect(expansions).toBeLessThanOrEqual(size + 4);
});

test("a shape cut off by the depth bound is collected again", async () => {
  // `Root.first` reaches `E` at depth 3 without `S`; `Root.second` reaches the
  // same `E` at the same depth with `S` under way. `E` names `S` three levels
  // down, where the path back to `E` would run past the depth bound: the first
  // path's collection is cut off inside `S` and says nothing about `E` under a
  // path that holds `S`.
  const { shapes } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `interface Root { first: First; second: Via }
interface First { next: Second }
interface Second { next: Third }
interface Third { next: Fourth }
interface Fourth { next: E }
interface Via { next: S }
interface S { next: C1; back: Back }
interface C1 { next: C2 }
interface C2 { next: E }
interface E { d1: D1 }
interface D1 { d2: D2 }
interface D2 { s: S }
interface Back { value: string }
export declare function open(config: Root): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  let level = field(field(shapes![0]!, "second"), "next");
  for (const name of ["next", "next", "next", "d1", "d2"]) level = field(level, name);
  // `S` is under way here, so the repeat guarantees no field, even though the
  // first path collected a shape for it deeper inside the declaration.
  expect([...field(level, "s").fields.keys()]).toEqual([]);
});

test("a declared type that contains itself still names nothing at the repeat", async () => {
  const { shapes } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `interface Root { first: Cyclic; second: Other }
interface Cyclic { d: Shared; self: Cyclic }
interface Other { x: Shared }
interface Shared { y: Cyclic }
export declare function open(config: Root): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  const root = shapes![0]!;
  // The first path reaches Shared with Cyclic under way, so the Cyclic it
  // names is the repeat, which guarantees no field.
  const repeated = field(field(field(root, "first"), "d"), "y");
  expect([...repeated.fields.keys()]).toEqual([]);
  // The second path reaches Shared at the same depth with nothing under way
  // that it names, and answers for itself: a shape whose collection met a
  // type under way is not the shape another path gets.
  const expanded = field(field(field(root, "second"), "x"), "y");
  expect([...expanded.fields.keys()].sort()).toEqual(["d", "self"]);
});

test("an overloaded export intersects a shared graph once per shape pair", async () => {
  const levels = 8;
  const fanout = 6;
  const { shapes, expansions } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `${sharedLevels(levels, fanout)}
export declare function open(config: Level0): boolean;
export declare function open(config: Level0, extra: boolean): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  // Both signatures name the same graph at the same position, so their
  // intersection is that graph, collected once for the whole declaration.
  expect(field(shapes![0]!, "a")).toBe(field(shapes![0]!, "b"));
  expect(expansions).toBeLessThanOrEqual(2 * levels);
});

test("a finished shape is not reused under a type it reached", async () => {
  // `Root` names `B` twice: at `first.b`, and again at `second.b` through `A`,
  // both at the same depth. The first path reaches `B` with nothing under way
  // and names `A` inside it; the second reaches the shape the first collected
  // while `A` is under way, where `B`'s `a` is the repeat and guarantees no
  // field.
  const { shapes } = await collected({
    "host.mjs": IMPLEMENTATION,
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
  });
  expect(shapes).not.toBeNull();
  // Five fields down from the parameter, so `Root` sits at depth 3 and both
  // paths reach `B` at depth 1.
  let root = shapes![0]!;
  for (let level = 0; level < 5; level++) root = field(root, "next");
  const first = field(field(root, "first"), "b");
  expect([...first.fields.keys()]).toEqual(["a"]);
  expect([...field(first, "a").fields.keys()]).toEqual(["b"]);
  const second = field(field(root, "second"), "b");
  expect(second).not.toBe(first);
  expect([...second.fields.keys()]).toEqual(["a"]);
  expect([...field(second, "a").fields.keys()]).toEqual([]);
});

test("a shared graph deeper than the depth bound stops at the work budget", async () => {
  // Ten levels with a fan-out of three are 3^10 paths through a graph the
  // depth bound cuts, so every path above the cut is collected again. The
  // collection stops spending work at its budget instead.
  const levels = 10;
  const fanout = 3;
  const started = Date.now();
  const { shapes, expansions } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `${sharedLevels(levels, fanout)}\nexport declare function open(config: Level0): boolean;\n`,
  });
  expect(shapes).not.toBeNull();
  expect(expansions).toBeLessThanOrEqual(8192 + levels);
  // The budget is a bound on work, not a slow path of its own.
  expect(Date.now() - started).toBeLessThan(20_000);
});

test("a field the budget reaches still widens its record", async () => {
  // `first` spends the collection's budget on a graph deeper than the depth
  // bound; `second` is walked afterwards, when nothing more is expanded. It
  // must widen what the implementation holds there, not claim it names no
  // field at all.
  const { shapes } = await collected({
    "host.mjs": IMPLEMENTATION,
    "host.d.mts": `${sharedLevels(10, 5)}
interface Plain { p: string }
export declare function open(config: { first: Level0; second: Plain }): boolean;
`,
  });
  expect(shapes).not.toBeNull();
  expect(field(shapes![0]!, "second").namesNothing).toBe(true);
});
