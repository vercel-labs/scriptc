/* One literal's field sets are the field sets of ONE lowering.
 *
 * A conditional spread's layout probe asks the enclosing literal's context what
 * it requires, and the answer is a checker TYPE mapped under the generic
 * bindings in force. `Row<T>` is the same checker type in every instance of
 * `make`, while `Row<unknown>` and `Row<string>` are different records, so a
 * memo keyed by the type alone answers the second instance with the first
 * instance's layout and refuses code the input type-checks. The contexts live
 * on one literal's lowering (object-literals.ts's SpreadLayoutScope), which is
 * where the bindings are fixed.
 *
 * The layout a context maps to is what the probe reads, from the shape's live
 * field list: shapes change in place (a recursive placeholder closing, an
 * assertion extending one), so a shape's identity is not a layout version.
 *
 * Both journal modes lower the program, and their IR must agree: a unit
 * replayed from a record never probes. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { compile } from "../src/index.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "scriptc-conditional-spread-instances-"));
});
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Two instances of one generic function that returns a record through a
 * conditional spread: the first instantiates the context with `unknown`, the
 * second with `string`, and both type-check. */
const PROGRAM = `interface Row<T> {
  marker: T;
  label?: string;
}

function make<T>(marker: T, colors?: string[]): Row<T> {
  return { marker, ...(colors && { label: "blue" }) };
}

console.log(make<unknown>(5, ["red"]).label);
console.log(make<string>("tag", []).label);
`;

async function lower(label: string): Promise<string> {
  // One entry for both builds: the IR records the source path, and the two
  // texts are compared for equality.
  const entry = join(directory, "main.ts");
  const outPath = join(directory, `${label}.ir.json`);
  writeFileSync(entry, PROGRAM);
  const result = await compile(entry, { outDir: directory, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(outPath, "utf8");
}

test("both instances of one literal keep the layout their own bindings give", async () => {
  const plain = await lower("plain");
  delete process.env["SCRIPTC_LOWER_JOURNAL"];
  process.env["SCRIPTC_LOWER_JOURNAL"] = "serial";
  const recorded = await lower("recorded");
  delete process.env["SCRIPTC_LOWER_JOURNAL"];
  expect(recorded).toBe(plain);
}, 120_000);
