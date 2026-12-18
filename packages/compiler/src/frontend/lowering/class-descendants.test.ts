import { expect, test } from "vitest";
import { descendantClasses } from "./class-descendants.js";

test("a class listed under two names is reached once", () => {
  // A class is a child of both its base's own name and its generic family,
  // and a deeper class hangs off both of those names: every level would
  // double the walk if a visited name were not pruned.
  const children = new Map<string, string[]>([
    ["Base", ["Level0", "Level0"]],
    ["Level0", ["Level1", "Level1"]],
    ["Level1", ["Level2", "Level2"]],
    ["Level2", []],
  ]);
  const reached = descendantClasses(children, "Base");
  expect(reached.sort()).toEqual(["Level0", "Level1", "Level2"]);
});

test("a reconverging path does not revisit a class", () => {
  const children = new Map<string, string[]>([
    ["A", ["B", "C"]],
    ["B", ["D"]],
    ["C", ["D"]],
    ["D", ["E"]],
    ["E", []],
  ]);
  const reached = descendantClasses(children, "A");
  expect(reached.sort()).toEqual(["B", "C", "D", "E"]);
  expect(new Set(reached).size).toBe(reached.length);
});

test("a long chain whose links carry two names stays linear", () => {
  const depth = 30;
  const children = new Map<string, string[]>();
  for (let level = 0; level < depth; level++)
    children.set(level === 0 ? "Base" : `Level${level - 1}`, [`Level${level}`, `Level${level}`]);
  children.set(`Level${depth - 1}`, []);
  const start = performance.now();
  const reached = descendantClasses(children, "Base");
  const elapsed = performance.now() - start;
  expect(reached.length).toBe(depth);
  // An unpruned walk follows every path: 2^30 visits for this map, which
  // exhausts the stack and the heap long before it finishes.
  expect(elapsed).toBeLessThan(1_000);
});

test("the start class is never part of its own descendants", () => {
  const children = new Map<string, string[]>([
    ["A", ["A", "B"]],
    ["B", []],
  ]);
  expect(descendantClasses(children, "A")).toEqual(["B"]);
});
