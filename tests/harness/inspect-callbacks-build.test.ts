/* util.inspect over options the program passes at run time, carrying a stylize
 * callback and a sorted comparator. The callbacks run JavaScript through the
 * checked-dynamic tier, so they belong to the SCR_INSPECT_CALLBACKS build of
 * scr_inspect.c: the packed variant, and — for a sanitized build, which
 * compiles the runtime from source itself — the define the C-source path names.
 *
 * Two fixtures keep the two facts apart. `direct.ts` calls inspect by name and
 * exercises the packed/C-source agreement; `through-value.ts` calls it through
 * the function value, which is a dynamic invocation of the function object
 * inspect builds and has no call site for the feature rule to name unless the
 * rule counts that object.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");

// Node's own answer for each fixture.
const rendered = [
  "{ <name:a>: <number:1>, <name:b>: [ <number:2>, <number:3> ] }",
  "{ a: 2, b: 1 }",
].join("\n");
const expected: Record<string, string> = {
  direct: rendered,
  "through-value": rendered,
  "console-options": rendered,
  "console-options-detached": rendered,
  "console-options-throwing-sorted": [
    "map caught: boom from the comparator",
    "set caught: boom from the comparator",
  ].join("\n"),
  "console-options-throwing-url": "url caught: boom from the comparator",
  // A comparator that throws is rethrown into the program's try/catch, from a
  // nested object entry and from every container path that renders entries.
  "throwing-sorted": "caught: boom from the comparator",
  "throwing-sorted-container": [
    "map caught: boom from the comparator",
    "set caught: boom from the comparator",
    "entries caught: boom from the comparator",
    "iterator caught: boom from the comparator",
  ].join("\n"),
};

const fixtures = [
  "direct",
  "through-value",
  "console-options",
  "console-options-detached",
  "console-options-throwing-sorted",
  "console-options-throwing-url",
  "throwing-sorted",
  "throwing-sorted-container",
] as const;

async function runFixture(name: string, sanitize: boolean): Promise<string> {
  const fixture = join(repoRoot, `tests/fixtures/inspect-callbacks/${name}.ts`);
  const key = createHash("sha256")
    .update(fixture)
    .update(readFileSync(fixture))
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `inspect-callbacks-${key}`);
  mkdirSync(outDir, { recursive: true });
  const result = await compile(fixture, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    ...(sanitize ? { sanitize: true } : {}),
  });
  if (!result.ok)
    throw new Error(
      "fixture failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  const run = await execFileAsync(result.binaryPath, [], {
    env: { ...process.env, ASAN_OPTIONS: "detect_leaks=1" },
    encoding: "utf8",
    timeout: 240_000,
  }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error);
  expect(run.stderr).toBe("");
  expect("code" in run ? run.code : 0).toBe(0);
  return run.stdout.trim();
}

for (const name of fixtures) {
  test(`inspect's run-time options callbacks answer (${name})`, async () => {
    expect(await runFixture(name, false)).toBe(expected[name]);
  }, 300_000);

  test.skipIf(process.platform !== "linux")(
    `a sanitized build selects the same callbacks build (${name})`,
    { timeout: 300_000 },
    async () => {
      expect(await runFixture(name, true)).toBe(expected[name]);
    },
  );
}
