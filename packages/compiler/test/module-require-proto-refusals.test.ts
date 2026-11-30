// A write to the PROTOTYPE's `require` — `alias.__proto__.require = f`,
// `Object.getPrototypeOf(alias).require = f`,
// `module.constructor.prototype.require = f` — is refused by name: the exact
// dispatch models a replaced prototype OBJECT, not a member replaced on the
// prototype the module inherits, so admitting the write would leave the
// loader answering the calls it meant to guard. The same shape convinced a
// build that the write was a plain member install once, which is why the
// refusal is pinned here.
//
// The counterpart is the plain object: a mock reached through a parameter
// whose every call passes a literal (`install({})`) keeps its ordinary
// member write and must compile (tests/corpus/module-require-install-mocks
// is its differential case).
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const execFileAsync = promisify(execFile);

const PROTOTYPE_WRITES = [
  "const alias = module; alias.__proto__.require = (id) => ({ id });",
  "const alias = module; Object.getPrototypeOf(alias).require = (id) => ({ id });",
  "module.constructor.prototype.require = (id) => ({ id });",
];

async function runProgram(body: string): Promise<{ ok: boolean; stderr: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-proto-require-"));
  try {
    const entry = join(dir, "main.cjs");
    // A later require site is what makes the write matter: the census runs
    // for the sites a file has.
    await writeFile(
      entry,
      `${body}\nconsole.log(String(require("fs").readFileSync.length >= 0));\n`,
    );
    const outPath = join(dir, "main.bin");
    const result = await compile(entry, { outDir: dir, outPath });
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

test("a write to the prototype's require refuses by name", async () => {
  for (const write of PROTOTYPE_WRITES) {
    const run = await runProgram(write);
    expect(run.ok, write).toBe(true);
    expect(run.stderr, write).toContain(
      "a write to the module object's prototype's require member",
    );
    expect(run.stderr, write).toContain("SC2020");
  }
});

test("a mock reached through a parameter keeps its plain member write", async () => {
  const result = await runProgram(
    [
      'function install(m) { m.require = () => "mock"; }',
      "install({});",
      "const mock = {};",
      "install(mock);",
      'console.log("mock", typeof mock.require);',
    ].join("\n"),
  );
  expect(result.ok, result.stderr).toBe(true);
  expect(result.stderr).toBe("");
});
