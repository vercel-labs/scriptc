import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

/** The names of every function a call node calls, and every method a
 * checked-dynamic invocation names, anywhere in `value`. */
function calledNames(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) calledNames(item, found);
    return found;
  }
  if (value === null || typeof value !== "object") return found;
  const node = value as { kind?: unknown; callee?: unknown; method?: unknown };
  if (node.kind === "call" && typeof node.callee === "string") found.push(node.callee);
  if (node.kind === "dynInvoke" && typeof node.method === "string")
    found.push(`dyn:${node.method}`);
  for (const child of Object.values(value)) calledNames(child, found);
  return found;
}

const PRELUDE = `
  interface Crate { id: number; label: string }
  const sides: [string, string, string] = ["left", "top", "right"];
  const fixed: readonly [number, number, number] = [4, 5, 6];
  const rows: [Crate[], Crate[]] = [[], [{ id: 1, label: "bolts" }]];
  const words: (string | string[])[] = ["oak", ["elm", "ash"]];
  const levels: (number | number[] | number[][])[] = [1, [2], [[3]]];
  function pick(n: number): Crate[] | string[] {
    return n > 0 ? ["loose"] : [{ id: 2, label: "nuts" }];
  }
  const either = pick(process.argv.length);
  const held: any[] = JSON.parse("[1,2,3]");
  const depth: number = process.argv.length;
`;

async function compileSource(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-array-receivers-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, `${PRELUDE}\nexport function run(): void {\n${body}\n}\nrun();\n`);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) return { ok: false as const, diagnostics: result.diagnostics };
    return { ok: true as const, module: deserializeModule(await readFile(outPath, "utf8")) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The helper families a body's calls reach (`%tuple.reduce.3a91bbab737b`
 * is `%tuple.reduce`) and the methods it invokes on checked-dynamic
 * values (`dyn:reduce`). */
async function familiesOf(body: string): Promise<Set<string>> {
  const result = await compileSource(body);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return new Set(
    calledNames(result.module.functions).map((name) => name.replace(/\.[0-9a-f]{6,}$/, "")),
  );
}

async function refusalOf(body: string): Promise<string> {
  const result = await compileSource(body);
  if (result.ok) throw new Error("expected a refusal");
  const first = result.diagnostics[0]!;
  return `${first.code}: ${first.message}`;
}

/** How many statements of `kind` the IR holds anywhere in `value`. */
function countStatements(value: unknown, kind: string): number {
  if (Array.isArray(value))
    return value.reduce((sum, item) => sum + countStatements(item, kind), 0);
  if (value === null || typeof value !== "object") return 0;
  const node = value as { kind?: unknown };
  const here = node.kind === kind ? 1 : 0;
  return here + Object.values(value).reduce((sum, child) => sum + countStatements(child, kind), 0);
}

/** How many capacity reservations (`arraySetLength` with `reserve`) the IR
 * holds anywhere in `value`. */
function countReserves(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + countReserves(item), 0);
  if (value === null || typeof value !== "object") return 0;
  const node = value as { kind?: unknown; reserve?: unknown };
  const here = node.kind === "arraySetLength" && node.reserve === true ? 1 : 0;
  return here + Object.values(value).reduce((sum, child) => sum + countReserves(child), 0);
}

/** The `.flat` walk helpers a body lowers to, in store order: the element
 * kind each returns and how many values it appends to its result. */
async function flatWalksOf(body: string): Promise<{ elem: string; stores: number }[]> {
  const result = await compileSource(body);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return result.module.functions
    .filter((fn) => fn.name.startsWith("%arr.flatTuple"))
    .map((fn) => {
      if (fn.returnType.kind !== "array") throw new Error("a walk must return an array");
      return {
        elem: fn.returnType.elem.kind,
        stores:
          countStatements(fn.body, "arraySet") + countStatements(fn.body, "arraySetUndefined"),
      };
    })
    .sort((a, b) => a.stores - b.stores);
}

test("a tuple's reduce, reduceRight and forEach read its positions in a helper of their own", async () => {
  const families = await familiesOf(`
    console.log(fixed.reduce((a, b) => a + b, 0), sides.reduceRight((a, b) => a + b));
    sides.forEach((side, index) => console.log(index, side));
  `);
  expect([...families].filter((name) => name.startsWith("%tuple.")).sort()).toEqual([
    "%tuple.forEach",
    "%tuple.reduce",
    "%tuple.reduceRight",
  ]);
  // No copy of the tuple goes through the array helpers.
  expect([...families].filter((name) => name.startsWith("%arr."))).toEqual([]);
});

test("flat over value-or-array elements decides each element by its arm", async () => {
  const mixed = await familiesOf(`console.log(words.flat().length, words.flat(2).length);`);
  expect(mixed.has("%arr.flatValueOrArray")).toBe(true);
  // A tuple of arrays is one level of plain nesting: the array intrinsic.
  const nested = await familiesOf(`console.log(rows.flat().length);`);
  expect(nested.has("%arr.flatValueOrArray")).toBe(false);
});

test("flat over tuple elements appends each position in order, at every depth", async () => {
  // A tuple occupies the storage an array does, and Node's flat flattens it
  // as one: a two-position tuple contributes two values. A depth past the
  // nesting the type has shares the walk of the depth that reaches the
  // bottom, which one helper shows.
  expect(
    await flatWalksOf(`
      const pairs: [number, number][] = [[1, 2], [3, 4]];
      console.log(pairs.flat().length, pairs.flat(2).length, pairs.flat(Infinity).length);
    `),
  ).toEqual([{ elem: "f64", stores: 2 }]);
  // Positions of different types join the result's element type.
  expect(
    await flatWalksOf(`
      const rows: [string, number][] = [["a", 1]];
      const held: (string | number)[] = rows.flat();
      console.log(held.length);
    `),
  ).toEqual([{ elem: "union", stores: 2 }]);
  // One level of a tuple of tuples leaves the inner tuples; two leave their
  // positions, so the walk has four appends.
  expect(
    await flatWalksOf(`
      const grid: [[number, number], [number, number]][] = [];
      console.log(grid.flat().length, grid.flat(2).length);
    `),
  ).toEqual([
    { elem: "record", stores: 2 },
    { elem: "f64", stores: 4 },
  ]);
  // An `unknown` result element holds every position as a dynamic value.
  expect(
    await flatWalksOf(`
      const rec: Record<string, unknown> = { a: 1 };
      console.log(Object.entries(rec).flat().length);
    `),
  ).toEqual([{ elem: "dyn", stores: 2 }]);
});

/** The tuple positions a body's `.flat` walk tests before it appends, by
 * name: the `recordHas` presence test an elided position needs. */
async function flatGuardedPositionsOf(body: string): Promise<string[]> {
  const result = await compileSource(body);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const names: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as { kind?: unknown; field?: unknown };
    if (node.kind === "recordHas" && typeof node.field === "string") names.push(node.field);
    for (const child of Object.values(value)) walk(child);
  };
  for (const fn of result.module.functions) if (fn.name.startsWith("%arr.flatTuple")) walk(fn.body);
  return names;
}

test("a tuple position's hole appends nothing, while a present undefined appends", async () => {
  // A hole and a written undefined share the position's type, so only the
  // slot tells them apart: the walk keeps the position's values behind its
  // presence test, which `.flat()` skips for a hole and keeps for a
  // present undefined, as Node does.
  expect(
    await flatGuardedPositionsOf(`
      const rows: [number, string | undefined, number][] = [[1, , 3], [4, undefined, 6]];
      console.log(rows.flat().length, rows.flat().join(","));
    `),
  ).toEqual(["1"]);
  // A depth that reaches a position two tuples down tests it there.
  expect(
    await flatGuardedPositionsOf(`
      type Inner = [number, number | undefined, number];
      const grid: [Inner, Inner][] = [];
      console.log(grid.flat(2).length);
    `),
  ).toEqual(["1", "1"]);
  // Positions whose type holds no undefined arm are always present: no test.
  expect(
    await flatGuardedPositionsOf(`
      const pairs: [number, number][] = [[1, 2]];
      console.log(pairs.flat().length);
    `),
  ).toEqual([]);
});

test("a union that two tuple positions name nests at each of their depths", async () => {
  // `Cell` carries an array arm, and the row names it once shallow and once
  // two tuples down, so the deeper position nests once past the shallower
  // one. A depth that reaches the deep position but not past it still holds
  // the union's values; one level more reaches the numbers inside its array
  // arm, which is what `.flat(Infinity)` does.
  expect(
    await flatWalksOf(`
      type Cell = number | number[];
      const rows: [Cell, [[Cell]]][] = [];
      console.log(rows.flat(3).length);
    `),
  ).toEqual([{ elem: "union", stores: 3 }]);
  expect(
    await flatWalksOf(`
      type Cell = number | number[];
      const rows: [Cell, [[Cell]]][] = [];
      console.log(rows.flat(4).length, rows.flat(Infinity).length);
    `),
  ).toEqual([{ elem: "f64", stores: 4 }]);
});

test("flat(0) over tuple elements copies through the array intrinsic", async () => {
  // Depth 0 leaves the elements as they are, so no walk is lowered: the
  // array intrinsic's copy.
  expect(
    await flatWalksOf(`
      const pairs: [number, number][] = [[1, 2]];
      console.log(pairs.flat(0).length, pairs.flat(-1).length);
    `),
  ).toEqual([]);
});

test("flat keeps the value-or-array and dynamic paths it had", async () => {
  // A tuple of arrays is one level of plain nesting: the array intrinsic.
  expect(await flatWalksOf(`console.log(rows.flat().length);`)).toEqual([]);
  const families = await familiesOf(`console.log(words.flat().length);`);
  expect(families.has("%arr.flatValueOrArray")).toBe(true);
});

test("a union of array types runs some, every and findIndex on the arm it holds", async () => {
  const families = await familiesOf(`
    console.log(
      either.some((x) => typeof x === "string"),
      either.every((x) => typeof x === "object"),
      either.findIndex((x) => typeof x === "string"),
    );
  `);
  for (const family of ["%arr.union", "%arr.some", "%arr.every", "%arr.findIndex"])
    expect(families.has(family), family).toBe(true);
});

test("an array held as a checked-dynamic value dispatches its reductions at run time", async () => {
  const families = await familiesOf(`
    console.log(
      held.reduce((a: number, b: number) => a + b, 0),
      held.reduceRight((a: number, b: number) => a + b),
      held.flat(),
      held.flatMap((n: number) => [n]),
      held.findLast((n: number) => n > 1),
      held.findLastIndex((n: number) => n > 1),
    );
  `);
  // (flatMap on such an array has its own lowering, which was there before.)
  for (const method of ["findLast", "findLastIndex", "flat", "reduce", "reduceRight"])
    expect(families.has(`dyn:${method}`), method).toBe(true);
});

test("the forms without an exact reading stay refused by name", async () => {
  expect(
    await refusalOf(`console.log(sides.reduce((acc, s, i, all) => acc + all.length, 0));`),
  ).toMatch(/^SC2020: 'tuple \.reduce callback array parameter'/);
  expect(await refusalOf(`console.log(rows.flat(depth).length);`)).toMatch(
    /^SC2020: 'tuple \.flat with a depth that is not a number literal'/,
  );
  expect(await refusalOf(`console.log(levels.flat().length);`)).toMatch(
    /^SC2020: '\.flat over elements with runtime-dependent array shape'/,
  );
  expect(await refusalOf(`console.log(words.flat(depth).length);`)).toMatch(/^SC2020: '\.flat /);
  // A position the result cannot hold: `any` makes the flattened element
  // type one the checker never names, so the call is refused rather than
  // left unflattened.
  expect(
    await refusalOf(`
      const loose: [string, any][] = [["a", 1]];
      console.log(loose.flat().length);
    `),
  ).toMatch(
    /^SC2020: '\.flat over tuple elements whose flattened element type is not the result type'/,
  );
});

test("flat with a runtime depth over tuple rows picks its walk by the depth", async () => {
  // Below one copies; each level up to the nesting has its own walk into
  // the checker's result type (the union of what every depth leaves).
  const body = `
    const grid: [[number, number], [number, number]][] = [];
    console.log(grid.flat(depth).length);
  `;
  expect(await flatWalksOf(body)).toEqual([
    { elem: "union", stores: 1 },
    { elem: "union", stores: 2 },
    { elem: "union", stores: 4 },
  ]);
  // A string depth converts as flat converts it, and still dispatches.
  expect(
    await flatWalksOf(`
      const pairs: [number, number][] = [];
      const text: string = String(depth);
      console.log(pairs.flat(text as unknown as number).length);
    `),
  ).toEqual([
    { elem: "union", stores: 1 },
    { elem: "union", stores: 2 },
  ]);
});

test("flat over an unknown position past the nesting takes the runtime's flat", async () => {
  // `unknown[]` is the checked-dynamic value itself: a depth that looks
  // inside an `unknown` position, literal or not, flattens at run time.
  for (const call of ["flat(2)", "flat(depth)"]) {
    const families = await familiesOf(`
      const rec: Record<string, unknown> = { a: 1 };
      console.log(Object.entries(rec).${call});
    `);
    expect(families.has("dyn:flat"), call).toBe(true);
  }
});

test("flat walks keep their temporaries in the walk and reserve fixed rows", async () => {
  // A tuple holding an array of a union: the element read is held in the
  // walk's own local before the store tests its undefined arm (a present
  // undefined or the value: two stores).
  expect(
    await flatWalksOf(`
      const mixed: [(number | string)[]][] = [[[1, "a"]]];
      console.log(mixed.flat(2).length);
    `),
  ).toEqual([{ elem: "union", stores: 2 }]);
  // A position that may be undefined stores a present undefined into the
  // checker's \`(number | undefined)[]\`.
  expect(
    await flatWalksOf(`
      const maybe: [number, number | undefined][] = [[1, undefined]];
      console.log(maybe.flat().length);
    `),
  ).toEqual([{ elem: "f64", stores: 3 }]);
  // Rows of fixed tuples reserve the result's storage up front; rows that
  // hold an array do not know their count.
  const reserves = async (body: string): Promise<number> => {
    const result = await compileSource(body);
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return result.module.functions
      .filter((fn) => fn.name.startsWith("%arr.flatTuple"))
      .reduce((sum, fn) => sum + countReserves(fn.body), 0);
  };
  expect(
    await reserves(`
      const pairs: [number, number][] = [[1, 2]];
      console.log(pairs.flat().length);
    `),
  ).toBe(1);
  expect(
    await reserves(`
      const wide: [string, number[]][] = [["a", [1]]];
      console.log(wide.flat(2).length);
    `),
  ).toBe(0);
});

test("flat leaves a fresh empty array where every value sits in an empty tuple", async () => {
  // `[[]][]` two levels down and `[][]` one level down have no values: no
  // walk, and the receiver still evaluates.
  for (const body of [
    `const wrapped: [[]][] = [[[]]]; console.log(wrapped.flat(2).length);`,
    `const empties: [][] = [[]]; console.log(empties.flat().length);`,
  ]) {
    expect(await flatWalksOf(body), body).toEqual([]);
    const families = await familiesOf(body);
    expect(
      [...families].some((name) => name.startsWith("%arr.flat")),
      body,
    ).toBe(false);
  }
});
