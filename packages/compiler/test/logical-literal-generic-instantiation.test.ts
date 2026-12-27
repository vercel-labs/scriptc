/* The literal-value proof (flowTypeOnlyNarrows and literalValueAt in
 * frontend/lowering/expressions/binary.ts) answers whether a declaration
 * holds a value fixed at compile time, and one of its questions — whether an
 * initializer produces a reference value (producesReferenceValue) — maps that
 * initializer's checker type through the active type-parameter bindings. The
 * same declaration inside a generic body therefore answers differently in two
 * instantiations of that body: `const value = id(x)` produces a reference
 * value when T is an array and not when it is a number.
 *
 * The proof's memo is keyed per binding context
 * (Lowerer.currentLiteralValueMemo). One map for the whole pass handed the
 * array instantiation's `true` to the number instantiation that lowered after
 * it. The test compiles both instantiations of that body in both orders and
 * reads how often a memo answer crossed a binding context, and that the
 * program's diagnostics do not depend on the order. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import {
  takeCrossContextLiteralValueReads,
  watchLiteralValueProofContexts,
} from "../src/frontend/lowering/expressions/binary.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-literal-generic-instantiation-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `function f<T>(x: T) { const value = id(x); return value; }` with the
 * logical pair that asks the proof: the proof runs for a pair whose left
 * operand's checker type carries only truthy values, and the assertion gives
 * both instantiations of the body one. */
const source = (instantiations: string): string => `
function id<T>(x: T): T { return x; }
function take(s: string): string { return s; }
function f<T>(x: T): void {
  const value = id(x);
  console.log((value as unknown as "text") && take("text"));
}
${instantiations}
`;

/** The answers that crossed binding contexts, and the diagnostics, for a
 * program with `instantiations` after `f`. */
function prove(instantiations: string, name: string) {
  const dir = join(directory, name);
  mkdirSync(dir);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source(instantiations));
  watchLiteralValueProofContexts();
  const { coverage } = analyze(entry, {});
  return {
    crossed: takeCrossContextLiteralValueReads(),
    diagnostics: coverage.diagnostics.map((d) => `${d.code}: ${d.message}`).sort(),
  };
}

test("an instantiation of a generic body never reads another's literal-value proof", () => {
  const arrayFirst = prove("f<number[]>([1]);\nf<number>(1);", "array-first");
  const numberFirst = prove("f<number>(1);\nf<number[]>([1]);", "number-first");
  expect(arrayFirst.crossed).toBe(0);
  expect(numberFirst.crossed).toBe(0);
  // The memo's answers are what the two orders could disagree about, so the
  // program's diagnostics must not change with the order either.
  expect(arrayFirst.diagnostics).toEqual(numberFirst.diagnostics);
});
