// The module object can reach a function that installs `require` through a
// spelling no census can enumerate: an alias of the install call, a comma or
// optional call, Object reached through ({}).constructor, a helper, or an
// array destructuring target. When only such an escape exists (no write the
// census tracks), a literal-builtin require site cannot ask the effective
// member without losing the loader's typed answer, so it refuses by name
// instead of answering the loader for a policy the program installed. A file
// that also has a tracked write asks the member at run time
// (tests/corpus/module-require-escape-routes is that differential case).
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const execFileAsync = promisify(execFile);

const ESCAPES = [
  'const set = Reflect.set; set(module, "require", guard);',
  'Reflect["set"](module, "require", guard);',
  '(0, Reflect.set)(module, "require", guard);',
  'const O = ({}).constructor; O.defineProperty(module, "require", { value: guard, configurable: true, writable: true });',
  "const fns = [Reflect.set]; fns[0](module, \"require\", guard);",
  'Reflect.set.bind(null)(module, "require", guard);',
  'Reflect.set?.call(null, module, "require", guard);',
  'const holder = { module }; Object.defineProperty(holder.module, "require", { value: guard, configurable: true, writable: true });',
];

async function runProgram(body: string): Promise<{ ok: boolean; stderr: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-escaped-require-"));
  try {
    const entry = join(dir, "main.cjs");
    await writeFile(
      entry,
      [
        'const guard = (id) => ({ readFileSync: () => `guard:${id}` });',
        body,
        'console.log("site", String(require("fs").readFileSync.length >= 0));',
        "",
      ].join("\n"),
    );
    const result = await compile(entry, { outDir: dir, outPath: join(dir, "main.bin") });
    if (!result.ok) return { ok: false, stderr: "" };
    try {
      await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
      return { ok: true, stderr: "" };
    } catch (error) {
      return { ok: true, stderr: String((error as { stderr?: string }).stderr ?? "") };
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a literal require site refuses by name when the module object escapes", async () => {
  for (const escape of ESCAPES) {
    const run = await runProgram(escape);
    expect(run.ok, escape).toBe(true);
    expect(run.stderr, escape).toContain(
      "a require whose answer depends on a module object that escapes",
    );
  }
});
