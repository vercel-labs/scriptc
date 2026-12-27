import { expect, test } from "vitest";
import {
  containers,
  mutateNumber,
  mutateString,
  primitiveEntries,
} from "../../scripts/fuzz-ir-mutations.mjs";

test("containers lists objects and arrays but not primitives", () => {
  const value = { a: 1, b: "two", c: [3], d: { e: true } };
  const listed = containers(value).map((entry: { key: string | number | null }) => entry.key);
  // Only the root object, the array and the nested object; a, b and the
  // array's number are primitives.
  expect(listed.sort()).toEqual(["c", "d", null].sort());
});

test("primitive entries are reachable through their parent container", () => {
  const value = { name: "keep", count: 2, nested: { text: "deep", list: [3] } };
  const strings = primitiveEntries(value, "string");
  expect(strings.map((entry: { value: unknown }) => entry.value)).toEqual(["keep", "deep"]);
  const numbers = primitiveEntries(value, "number");
  expect(numbers.map((entry: { value: unknown }) => entry.value)).toEqual([2, 3]);
});

test("string and number mutators change a primitive field instead of replaying the seed", () => {
  const value = { value: 1, label: "name" };
  const zero = () => 0;
  expect(mutateString(value, zero)).toBe(true);
  expect(value.label).toBe("");
  expect(mutateNumber(value, zero)).toBe(true);
  expect(value.value).toBe(0);
});

test("the mutators change empty and zero fields instead of choosing the same value", () => {
  const value = { text: "", count: 0 };
  const zero = () => 0;
  expect(mutateString(value, zero)).toBe(true);
  expect(value.text).not.toBe("");
  expect(mutateNumber(value, zero)).toBe(true);
  expect(Object.is(value.count, 0)).toBe(false);
});
