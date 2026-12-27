/* A first-value chain (`map.keys().next().value`) asks whether it runs before
 * every write of a Map.prototype member under a computed key. For a write
 * inside a hoisted function declaration, answering that asks whether the
 * module names the function before the chain — and the answer used to walk
 * the whole source file per write, so N chains and N such functions cost
 * cubic work: 80 chains and 80 functions took 1.1 s, 160 3.7 s and 320 24.7 s
 * on the live head. The identifiers of a source file are now indexed once
 * (identifierUses), so indexing is linear in the program and each question is
 * a lookup instead of a file walk; the pass as a whole still does its own work
 * per chain, and this test makes no claim about that.
 *
 * The test counts identifiers walked, not seconds, so it does not depend on
 * the machine. The program grows linearly in the number of functions and
 * chains, so doubling both doubles the count of identifier indexing, which is
 * itself linear in the program; a per-pair file walk would grow by the cube
 * (about eight times) and fail. The map's value type is an opaque handle,
 * which has no boxed iterator: an empty diagnostic list also proves each chain
 * still folds instead of taking the ordinary call. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import { takeBuiltinReachabilityIdentifiers } from "../src/frontend/lowering/builtin-member-readers.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-prototype-write-reachability-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `count` first-value chains over a map with an opaque value type, and
 * `count` hoisted functions that write Map.prototype under a computed key.
 * The functions are never named before a chain, so every chain runs before
 * every write and folds. */
function program(count: number): string {
  const lines = [
    'import type { SecureContext } from "node:tls";',
    "const map = new Map<string, SecureContext>();",
  ];
  for (let index = 0; index < count; index++) lines.push(`const key${index} = "values";`);
  for (let index = 0; index < count; index++)
    lines.push(`console.log(String(map.keys().next().value));`);
  for (let index = 0; index < count; index++)
    lines.push(
      `function write${index}(): void { (Map.prototype as any)[key${index}] = () => {}; }`,
    );
  return `${lines.join("\n")}\n`;
}

/** The source-file identifiers the reachability index walked for this size. */
function identifiersWalked(count: number): number {
  const dir = join(directory, `chains-${count}`);
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, program(count));
  takeBuiltinReachabilityIdentifiers();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((item) => `${item.code}: ${item.message}`)).toEqual([]);
  return takeBuiltinReachabilityIdentifiers();
}

test("a reachable computed-key write still refuses the fold", () => {
  const dir = join(directory, "reachable-write");
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(
    entry,
    [
      'import type { SecureContext } from "node:tls";',
      "const map = new Map<string, SecureContext>();",
      'const key = "values";',
      "function write(): void { (Map.prototype as any)[key] = () => {}; }",
      "write();",
      "console.log(String(map.keys().next().value));",
      "",
    ].join("\n"),
  );
  const { coverage } = analyze(entry, {});
  const found = coverage.diagnostics.map((item) => `${item.code}: ${item.message}`);
  expect(
    found.some((line) => line.includes("SC1090") && line.includes("under a computed key")),
  ).toBe(true);
});

test("identifier indexing stays linear in functions and chains", () => {
  const short = identifiersWalked(50);
  const middle = identifiersWalked(100);
  const long = identifiersWalked(200);
  expect(short).toBeGreaterThan(0);
  expect(middle).toBeGreaterThan(short);
  expect(long).toBeGreaterThan(middle);
  expect(long).toBeLessThanOrEqual(middle * 2.5);
}, 120_000);
