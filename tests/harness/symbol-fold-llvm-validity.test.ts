/* Every module the fold emits must still be valid textual LLVM. The fold
 * renames references, and a named struct type has to be defined before its
 * first use: a class whose kept name was declared after a use of another
 * member produced a module that llvm-as rejected ("base element of
 * getelementptr must be sized") and the sanitized C-source path could not
 * build. These programs exercise type classes across generic instances,
 * including the generator-protocol ones that first showed it.
 *
 * Needs llvm-as on PATH (or the repo's LLVM 22 install); skipped without it.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

function tool(name: string): string | null {
  const candidates = [name, `${name}-22`, `/usr/lib/llvm-22/bin/${name}`, `/usr/bin/${name}-22`];
  for (const candidate of candidates) {
    const found = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (found.status === 0) return candidate;
  }
  return null;
}

const llvmAs = tool("llvm-as");
const opt = tool("opt");

const fixtures = [
  "tests/harness/fixtures/generic-symbol-fold/single.ts",
  "tests/harness/fixtures/generic-symbol-fold/sameoffset.ts",
  "tests/harness/fixtures/generic-symbol-fold/distinct.ts",
];
const corpus = [
  "tests/corpus/9982-generic-generator-methods-protocol.ts",
  "tests/corpus/4987-generator-closures-methods.ts",
  "tests/corpus/generic-symbol-fold.ts",
  "tests/corpus/generic-symbol-fold-weak.ts",
  "tests/corpus/generic-symbol-fold-views.ts",
];

let dir = "";

async function emit(name: string): Promise<string> {
  const entry = join(repoRoot, name);
  const out = join(dir, `${name.replaceAll("/", "_")}.ll`);
  const result = await compile(entry, {
    outDir: dir,
    outPath: out,
    outputKind: "llvm",
    optimization: "release",
  });
  if (!result.ok)
    throw new Error(
      `${name}: ` + result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"),
    );
  return out;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-fold-llvm-validity-"));
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

describe.skipIf(llvmAs === null)("folded modules assemble", () => {
  test("llvm-as accepts every emitted module", async () => {
    for (const name of [...fixtures, ...corpus]) {
      const file = await emit(name);
      const assembled = spawnSync(llvmAs!, [file, "-o", join(dir, "module.bc")], {
        encoding: "utf8",
        timeout: 120_000,
      });
      expect(assembled.status, `${name}\n${assembled.stderr}`).toBe(0);
      if (opt === null) continue;
      const verified = spawnSync(
        opt,
        ["-passes=verify", join(dir, "module.bc"), "-o", join(dir, "v.bc")],
        {
          encoding: "utf8",
          timeout: 120_000,
        },
      );
      expect(verified.status, `${name}\n${verified.stderr}`).toBe(0);
    }
  }, 600_000);
});
