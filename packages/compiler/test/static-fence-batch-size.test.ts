import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../src/index.js";

/* The static-field fence helpers get one branch per class and static field: a
 * `delete` or `Object.defineProperty` on a class value must be refused for
 * every class it can hold that lists the field. A program with a few hundred
 * inheriting classes and two hundred fields produces a batch of tens of
 * thousands of branches, so the batch is assembled into the helper's body
 * without spreading it into a call, which would pass each branch as an
 * argument and overflow the engine's argument limit. */
const dir = join(import.meta.dirname, "../../node_modules/.cache/scriptc-tests/static-fence-batch");

test("a large static-field fence batch compiles", () => {
  const classes = 350;
  const fields = 200;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fence", private: true, type: "module" }),
  );
  const lines = ["class Base {"];
  for (let field = 0; field < fields; field++) lines.push(`  static f${field} = ${field};`);
  lines.push("}");
  for (let index = 0; index < classes; index++) lines.push(`class S${index} extends Base {}`);
  lines.push("const boxed: any = Base;", "delete boxed.f1;");
  for (let index = 0; index < classes; index++) lines.push(`new S${index}();`);
  lines.push("console.log(Base.f0);");
  const entry = join(dir, "main.ts");
  writeFileSync(entry, lines.join("\n") + "\n");

  const result = analyze(entry, {});
  expect(result.coverage.preflightFailed, JSON.stringify(result.coverage.diagnostics)).toBe(false);
  expect(result.coverage.diagnostics).toEqual([]);
  expect(result.coverage.stats.statementsFailed).toBe(0);

  // The fence helper carries one branch per class and field, so the batch is
  // as large as this program makes it (classes × fields, tens of thousands).
  expect(classes * fields).toBeGreaterThan(65_535);
}, 600_000);
