import { expect, test } from "vitest";
import { methodNameAncestry } from "./method-name-ancestry.js";

/** One chain of `depth` classes, each declaring a member no other class uses. */
function chain(
  depth: number,
): [
  roots: number[],
  baseOf: (node: number) => number | undefined,
  ownNames: (node: number) => readonly string[],
] {
  const bases = new Map<number, number>();
  for (let level = 1; level < depth; level++) bases.set(level, level - 1);
  return [[depth - 1], (node) => bases.get(node), (node) => [`m${node}`]];
}

const sorted = (holders: ReadonlySet<number>): number[] => [...holders].sort((a, b) => a - b);

test("an inherited member reaches every subclass, an own member only its descenders", () => {
  const ancestry = methodNameAncestry(...chain(4));
  expect(sorted(ancestry.holdersOf("m0"))).toEqual([0, 1, 2, 3]);
  expect(sorted(ancestry.holdersOf("m2"))).toEqual([2, 3]);
  expect(sorted(ancestry.holdersOf("m3"))).toEqual([3]);
  expect(sorted(ancestry.holdersOf("absent"))).toEqual([]);
});

test("two roots sharing an ancestor list that ancestor once", () => {
  // 3 -> 1 -> 0 and 4 -> 2 -> 0: both branches inherit what 0 declares.
  const bases = new Map([
    [1, 0],
    [2, 0],
    [3, 1],
    [4, 2],
  ]);
  const ancestry = methodNameAncestry(
    [3, 4],
    (node: number) => bases.get(node),
    (node: number) => (node === 0 ? ["shared"] : []),
  );
  expect(sorted(ancestry.holdersOf("shared"))).toEqual([0, 1, 2, 3, 4]);
});

test("a heritage cycle answers every member the cycle declares, once", () => {
  // Unchecked JavaScript can declare `class A extends B {}` and `class B
  // extends A {}` in code the program never runs.
  const bases = new Map([
    [0, 1],
    [1, 0],
  ]);
  const ancestry = methodNameAncestry(
    [0],
    (node: number) => bases.get(node),
    (node: number) => [`m${node}`],
  );
  expect(sorted(ancestry.holdersOf("m0"))).toEqual([0, 1]);
  expect(sorted(ancestry.holdersOf("m1"))).toEqual([0, 1]);
  expect(sorted(ancestry.holdersOf("absent"))).toEqual([]);
});

test("a tail hanging off a heritage cycle keeps its own members out of the cycle", () => {
  // Leaf -> A -> B -> A: the tail inherits from the cycle, never the cycle from
  // the tail. Walking a chain into a cycle and storing its names on every class
  // the walk visited would also report `leafOnly` on A and B.
  const A = 0;
  const B = 1;
  const Leaf = 2;
  const bases = new Map([
    [Leaf, A],
    [A, B],
    [B, A],
  ]);
  const own = new Map<number, string[]>([
    [Leaf, ["leafOnly"]],
    [A, ["cycleMember"]],
  ]);
  const ancestry = methodNameAncestry(
    [Leaf],
    (node: number) => bases.get(node),
    (node: number) => own.get(node) ?? [],
  );
  expect(sorted(ancestry.holdersOf("leafOnly"))).toEqual([Leaf]);
  expect(sorted(ancestry.holdersOf("cycleMember"))).toEqual([A, B, Leaf]);
});

test("a long chain of one unique member per class builds once and stays linear", () => {
  const depth = 20_000;
  const bases = new Map<number, number>();
  for (let level = 1; level < depth; level++) bases.set(level, level - 1);
  let baseVisits = 0;
  let ownNameVisits = 0;
  const ancestry = methodNameAncestry(
    [depth - 1],
    (node: number) => {
      baseVisits++;
      return bases.get(node);
    },
    (node: number) => {
      ownNameVisits++;
      return [`m${node}`];
    },
  );
  expect(ancestry.holdersOf("m0").size).toBe(depth);
  // Building the index reads each class's names and base exactly once.
  expect(ownNameVisits).toBe(depth);
  expect(baseVisits).toBe(depth);
  // Storing a full inherited set per class would retain depth*(depth+1)/2 =
  // 200M name entries for this chain; the index retains one own member per
  // class.
  expect(ancestry.retainedNameCount).toBe(depth);
  // Later queries answer from the built index and never rebuild it.
  expect(sorted(ancestry.holdersOf(`m${depth - 1}`))).toEqual([depth - 1]);
  expect(sorted(ancestry.holdersOf("absent"))).toEqual([]);
  expect(ownNameVisits).toBe(depth);
  expect(baseVisits).toBe(depth);
});

test("answers match a per-root ancestor walk", () => {
  let seed = 1;
  const random = (): number => {
    seed = (seed * 1103515245 + 12345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const names = ["a", "b", "c", "d"];
  for (let round = 0; round < 25; round++) {
    const size = 60;
    const bases = new Map<number, number>();
    for (let node = 1; node < size; node++)
      if (random() < 0.9) bases.set(node, Math.floor(random() * node));
    const own = new Map<number, string[]>();
    for (let node = 0; node < size; node++)
      own.set(
        node,
        names.filter(() => random() < 0.3),
      );
    const roots = [...own.keys()].filter(() => random() < 0.2);
    const ancestry = methodNameAncestry(
      roots,
      (node: number) => bases.get(node),
      (node: number) => own.get(node)!,
    );
    for (const name of names) {
      // Every class between a root and a declaration of the name holds it, and
      // so does every class above the declaration that the roots reach.
      const relevant = new Set<number>();
      for (const root of roots)
        for (let node: number | undefined = root; node !== undefined; node = bases.get(node)) {
          if (relevant.has(node)) break;
          relevant.add(node);
        }
      const expected = new Set<number>();
      for (const node of relevant) {
        const seen = new Set<number>();
        for (let current: number | undefined = node; current !== undefined;) {
          if (seen.has(current)) break;
          seen.add(current);
          if (own.get(current)!.includes(name)) {
            expected.add(node);
            break;
          }
          current = bases.get(current);
        }
      }
      expect(sorted(ancestry.holdersOf(name))).toEqual([...expected].sort((a, b) => a - b));
    }
  }
});
