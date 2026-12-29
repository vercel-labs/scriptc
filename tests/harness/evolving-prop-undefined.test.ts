/* Assignment-inferred JavaScript object properties bind undefined-capable
 * (upstream #5465 / #5642): an object literal key written only conditionally
 * is not promised on every path, so reads of it — destructured or direct —
 * must bind undefined when it is absent, exactly as Node does, instead of
 * dying in the checked conversion to the checker-inferred type. */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

async function compileAndRunNode(
  name: string,
  source: string,
): Promise<{ stdout: string; stderr: string }> {
  const key = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const outDir = join(cacheDir, `evolving-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.cjs`);
  writeFileSync(file, source);
  const result = await compile(file, { outPath: join(outDir, name), outDir, backend: "llvm" });
  if (!result.ok) {
    throw new Error(
      "program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  const run = async (executable: string, args: string[]) => {
    const { stdout, stderr } = await execFileAsync(executable, args, { encoding: "utf8" });
    return { stdout, stderr };
  };
  const actual = await run(result.binaryPath, []);
  const expected = await run(process.execPath, [file]);
  expect(actual.stdout).toEqual(expected.stdout);
  return actual;
}

describe("assignment-inferred JavaScript properties bind undefined-capable", () => {
  test("destructuring a conditionally written key binds undefined (#5465 repro)", async () => {
    await compileAndRunNode(
      "evolving-destructure",
      `
      "use strict";
      function aggregate(flag) {
        const bag = {};
        if (flag) bag.isInt = true;
        return bag;
      }
      function select(flag) {
        const { isInt: tag } = aggregate(flag);
        return tag ? "int" : "float";
      }
      console.log(select(false), select(true));
      `,
    );
  });

  test("destructured use beyond truthiness sees undefined, not a conversion throw", async () => {
    await compileAndRunNode(
      "evolving-typeof",
      `
      "use strict";
      function aggregate(flag) {
        const bag = {};
        if (flag) bag.isInt = true;
        return bag;
      }
      const { isInt } = aggregate(false);
      console.log(typeof isInt, isInt === undefined);
      `,
    );
  });

  test("unconditionally written keys keep their values", async () => {
    await compileAndRunNode(
      "evolving-unconditional",
      `
      "use strict";
      function aggregate(flag) {
        const bag = {};
        bag.always = 7;
        if (flag) bag.isInt = true;
        return bag;
      }
      const { always, isInt } = aggregate(false);
      console.log(always, typeof isInt);
      `,
    );
  });
});
