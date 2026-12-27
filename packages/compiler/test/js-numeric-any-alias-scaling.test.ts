/* Whether a JavaScript function returns a numeric operation over an `any`
 * operand (`a - b`, which can answer a BigInt) follows each returned name
 * through the unannotated locals it aliases (`const r = a - b; const s = r;
 * return s`). Following the chain again for every return, and reading the
 * `@type` comments of the declarators before each binding again at every
 * hop, cost the product of the aliases, the returns and the declarators.
 * Each binding is now resolved once per function and each declaration list
 * read once.
 *
 * The test counts the analysis's steps, not seconds, so it does not depend
 * on the machine: eight times the aliases must cost at most about eight
 * times the steps, and a further return a step or two however long the
 * chain is. Walking the chain per return costs a step per alias for each
 * return instead. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import { takeNumericAnySteps } from "../src/frontend/lowering/function-returns.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-numeric-any-alias-scaling-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A JavaScript function with a chain of `aliases` locals and `returns`
 * returns of the chain's last name. `list` declares the locals in one
 * declaration; otherwise each has its own statement. The chain ends in a
 * Number (`+` over `any` is not a numeric-only operation), so no return
 * stops the analysis early and every return is checked. */
function program(aliases: number, returns: number, list: boolean): string {
  const names = Array.from({ length: aliases }, (_, index) => `s${index}`);
  const declarators = names.map(
    (name, index) => `${name} = ${index === 0 ? "r" : names[index - 1]}`,
  );
  const last = names[aliases - 1]!;
  const lines = ["function pick(a, b) {", "  var r = 0;"];
  if (list) lines.push(`  var ${declarators.join(", ")};`);
  else for (const declarator of declarators) lines.push(`  var ${declarator};`);
  for (let index = 0; index < returns; index++) lines.push(`  if (a === ${index}) return ${last};`);
  lines.push(`  return ${last};`, "}");
  lines.push("console.log(pick(1, 2), pick(-1, 2));");
  return `${lines.join("\n")}\n`;
}

/** The analysis steps the program costs. */
function steps(aliases: number, returns: number, list: boolean): number {
  const dir = join(directory, `${list ? "list" : "statements"}-${aliases}-${returns}`);
  mkdirSync(dir);
  const entry = join(dir, "main.js");
  writeFileSync(entry, program(aliases, returns, list));
  takeNumericAnySteps();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  expect(execFileSync(process.execPath, [entry], { encoding: "utf8" })).toBe("0 0\n");
  return takeNumericAnySteps();
}

for (const list of [false, true])
  test(`an alias chain ${list ? "in one declaration list" : "of statements"} costs steps linear in its aliases and returns`, () => {
    // Eight times the aliases: at most about eight times the steps.
    const short = steps(125, 50, list);
    const long = steps(1_000, 50, list);
    expect(short).toBeGreaterThan(125);
    expect(long).toBeLessThanOrEqual(short * 8 * 1.25);
    // A further return of a 1,000-long chain costs a step or two, not a walk
    // of the chain.
    const more = steps(1_000, 400, list);
    expect(more - long).toBeLessThanOrEqual((400 - 50) * 2);
  }, 600_000);
