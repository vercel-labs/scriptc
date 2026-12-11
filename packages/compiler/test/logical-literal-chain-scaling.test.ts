/* Proving that a logical pair's left operand is a compile-time literal walks
 * the initializer chain behind it (literalValueAt). The proof used to start
 * from a fresh memo for every pair and copy the ancestor set at every logical
 * step, so a chain of N numeric consts cost O(N^3) proof work and O(N^2)
 * ancestry allocations: 400 links took 1.7 s, 800 4.5 s and 1,600 32 s. One
 * memo per binding context now serves the lowering pass — the module-level
 * chain below reads the pass-wide one — and the walk adds and removes its
 * symbols in place.
 *
 * The test counts proof symbols, not seconds, so it does not depend on the
 * machine: for a chain, the symbols added by links 201 to 300 must not exceed
 * those added by links 101 to 200 by more than a quarter. That holds for a
 * linear cost, and fails for a quadratic one (1.67 times) and for anything
 * steeper. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import { takeLiteralValueProofSymbols } from "../src/frontend/lowering/expressions/binary.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-literal-chain-scaling-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `links` consts, each a logical pair of the previous one, and a pair at the
 * use that the proof folds from the chain. */
function chain(links: number): string {
  const lines = ["const v0 = 1;"];
  for (let i = 1; i <= links; i++) {
    const previous = `v${i - 1}`;
    const operator = i % 2 === 0 ? "||" : "&&";
    lines.push(`const v${i} = ${previous} ${operator} ${previous};`);
  }
  lines.push(`console.log(v${links} && "ok");`);
  return `${lines.join("\n")}\n`;
}

/** The proof symbols a `links`-long chain costs. */
function proofSymbols(links: number): number {
  const dir = join(directory, `chain-${links}`);
  mkdirSync(dir);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, chain(links));
  takeLiteralValueProofSymbols();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeLiteralValueProofSymbols();
}

test("each further const in a logical chain costs one proof symbol", () => {
  const short = proofSymbols(100);
  const middle = proofSymbols(200);
  const long = proofSymbols(300);
  expect(middle).toBeGreaterThan(short);
  expect(long - middle).toBeLessThanOrEqual((middle - short) * 1.25);
}, 120_000);
