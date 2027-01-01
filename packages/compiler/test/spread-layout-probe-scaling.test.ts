/* A literal of many conditional spreads costs work in proportion to its
 * spreads.
 *
 * The layout probe behind `...(c && { k: v })` (andSpreadOf's
 * carrierMissesContextField) decides whether the carrier literal can be built
 * against the enclosing literal's record. It read that record's whole field
 * list on every question, and the two lookaheads that collect the names a
 * later contributor defines (laterDefiningProps) answered one spread by
 * scanning that spread's whole suffix and re-probing every conditional
 * descriptor after it. So a literal with N spreads into a record of N fields
 * probed the same carriers N/2 times each, rebuilt the record's field set each
 * time, and cost a cubic compile.
 *
 * The lookahead now reads the literal's contributors once, forward from the
 * first spread, and the field sets live on the literal's lowering
 * (SpreadLayoutScope), one build per context. The numbers below are what the
 * counters say, not seconds: a fact about the lowering rather than the machine.
 *
 * `fieldInspections` counts the fields read while a field set is built or
 * checked, `contributorVisits` the properties a lookahead reads (and the spread
 * descriptors it probes), and `propertyQuestions` the times the checker is asked
 * whether a context carries a name its shape does not. Contributors are one per
 * spread, and field inspections one per (spread, field): the field-by-field
 * desugar reads that many fields anyway, and neither may grow with the number
 * of spreads beyond it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/index.js";
import { takeSpreadLayoutWork } from "../src/frontend/lowering/expressions/object-literals.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-spread-layout-scaling-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `spreads` conditional spreads collected into one literal whose context is a
 * record of `width` optional fields. Each spread writes a declared field when
 * `declared`, and a key the context lacks otherwise; both readings ask the
 * context what it carries, the second one through the checker. */
function program(spreads: number, width: number, declared: boolean): string {
  const fields = Array.from({ length: width }, (_, i) => `  f${i}: string;`).join("\n");
  const declarations = Array.from(
    { length: spreads },
    (_, i) => `declare const r${i}: Row | undefined;`,
  ).join("\n");
  const items = Array.from({ length: spreads }, (_, i) =>
    declared
      ? `  ...(r${i} && { f${i % width}: "v" }),`
      : i % 2 === 0
        ? `  ...(r${i} && { f${i % width}: "v" }),`
        : `  ...(r${i} && { x${i}: "v" }),`,
  ).join("\n");
  return `interface Row {\n${fields}\n}\n${declarations}\nconst out: Partial<Row> = {\n${items}\n};\nconsole.log(out.f0);\n`;
}

/** The work `spreads` conditional spreads into a context of `spreads` fields
 * took. */
function layoutWork(name: string, spreads: number, declared: boolean) {
  const dir = join(directory, `${name}-${spreads}-${declared ? "declared" : "mixed"}`);
  mkdirSync(dir);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, program(spreads, spreads, declared));
  takeSpreadLayoutWork();
  const { coverage } = analyze(entry, {});
  expect(coverage.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return takeSpreadLayoutWork();
}

test("each further conditional spread costs the same lookahead work", () => {
  const short = layoutWork("mixed", 40, false);
  const long = layoutWork("mixed", 160, false);
  // The mixed literal asks the checker about the keys its context lacks, so
  // every counter covers work here; a bound between two zeroes proves nothing.
  expect(short.contributorVisits).toBeGreaterThan(0);
  expect(short.fieldInspections).toBeGreaterThan(0);
  expect(short.propertyQuestions).toBeGreaterThan(0);
  // Four times the spreads may cost no more than a quarter more work per
  // spread, and per field of the context. A suffix scan per spread visits each
  // contributor once per earlier spread, so it grew with the spread count.
  expect(long.contributorVisits / 160).toBeLessThanOrEqual((short.contributorVisits / 40) * 1.25);
  expect(long.fieldInspections / (160 * 160)).toBeLessThanOrEqual(
    (short.fieldInspections / (40 * 40)) * 1.25,
  );
  expect(long.propertyQuestions / 160).toBeLessThanOrEqual((short.propertyQuestions / 40) * 1.25);
}, 120_000);

test("a literal of declared keys still reads its contributors and its fields", () => {
  // The same literal without a key the context lacks: no checker question is
  // asked, and the counters must still see the lookahead's visits and the
  // field sets it read. Work that counts nothing cannot bound anything.
  const short = layoutWork("declared", 40, true);
  const long = layoutWork("declared", 160, true);
  expect(short.contributorVisits).toBeGreaterThan(0);
  expect(short.fieldInspections).toBeGreaterThan(0);
  expect(short.propertyQuestions).toBe(0);
  expect(long.contributorVisits / 160).toBeLessThanOrEqual((short.contributorVisits / 40) * 1.25);
  expect(long.fieldInspections / (160 * 160)).toBeLessThanOrEqual(
    (short.fieldInspections / (40 * 40)) * 1.25,
  );
}, 120_000);
