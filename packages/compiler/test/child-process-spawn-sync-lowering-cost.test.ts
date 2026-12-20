/* A spawnSync whose options value the compiler cannot read member by member
 * falls back to cp.spawnSyncDynamic, and that fallback used to lower the
 * arguments and the options a second time: the record probe lowered the
 * options, the fallback lowered them again through lowerExprExpecting, and
 * lowerChildArgsArg ran again for the argument list. Each duplicate is one
 * extra lowering per launch, and a launch nested inside another launch's
 * arguments repeats the duplicates of every level it wraps, so the cost grew
 * with the chain instead of with its length.
 *
 * The test counts lowerings, not seconds: the same chain is lowered with a
 * checked-dynamic options value and with a literal one, which never had the
 * second pass, and the two must cost the same. That holds only when the
 * fallback reuses the values it was handed; a chain that lowers each link
 * twice costs a fifth more than its literal twin. The dynamic chain is also
 * held to the same linear growth across lengths the rest of the suite uses,
 * so a future duplicate that compounds is reported as growth rather than as
 * a wall-clock difference between machines. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import {
  setLowerExprAttemptsFloor,
  takeLowerExprAttemptsPeak,
} from "../src/frontend/lowering/lower-exprs.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-spawn-sync-lowering-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `links` launches, each passing the previous one's output as its only
 * argument; `options` is the source text of the options argument. */
function nestedLaunches(links: number, options: string): string {
  let expression = '"x"';
  for (let i = 0; i < links; i++)
    expression = `spawnSync("/bin/echo", [${expression}], ${options}).stdout.trim()`;
  return `import { spawnSync } from "node:child_process";
const opts: any = { encoding: "utf8" };
console.log(${expression});
`;
}

/** The most lowerings one statement of `source` took. */
function lowerings(name: string, source: string): number {
  const dir = join(directory, name);
  mkdirSync(dir);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source);
  takeLowerExprAttemptsPeak();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeLowerExprAttemptsPeak();
}

test("a launch nested in another launch's arguments costs the same as one with a literal options value", () => {
  // Out of the way of the per-node budget, which is what stops a chain that
  // multiplies at every link.
  const previous = setLowerExprAttemptsFloor(20_000);
  try {
    const dynamic = lowerings("dynamic", nestedLaunches(24, "opts"));
    const literal = lowerings("literal", nestedLaunches(24, '{ encoding: "utf8" }'));
    expect(dynamic).toBe(literal);
  } finally {
    setLowerExprAttemptsFloor(previous);
  }
}, 120_000);

test("a nested launch chain's lowering grows no faster than its length", () => {
  const previous = setLowerExprAttemptsFloor(20_000);
  try {
    const short = lowerings("growth-8", nestedLaunches(8, "opts"));
    const middle = lowerings("growth-16", nestedLaunches(16, "opts"));
    const long = lowerings("growth-24", nestedLaunches(24, "opts"));
    expect(middle).toBeGreaterThan(short);
    expect(long - middle).toBeLessThanOrEqual((middle - short) * 1.25);
  } finally {
    setLowerExprAttemptsFloor(previous);
  }
}, 120_000);
