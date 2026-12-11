/* The symbol-only fold's size effect on the generic-instantiation repro
 * (tests/harness/fixtures/generic-symbol-fold): a component factory whose
 * `Root` body and lifted closures are emitted once per distinct `Props` type.
 * Two instantiation groups whose prop types place every accessed field at the
 * same offset are instruction-identical apart from the per-type symbols, and
 * the compiler emits one body for both. When the two types move a field
 * (`distinct`), the bodies differ and stay separate — that case needs shared
 * field layouts, which the fold does not do.
 *
 * The ceilings are deltas between builds of one checkout and one runtime
 * pack, so they hold across toolchain and pack revisions. Measured with the
 * verified baselines (`fit-single` 132,752 B, `fit-same` +2,088,
 * `fit-distinct` +15,224, `fit-distinct-sameoffset` +15,408): after the fold
 * `sameoffset` is +2,360 B over `single` (one `_Root` body), while `distinct`
 * stays at +14,512. */
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/harness/fixtures/generic-symbol-fold");

// The linked-size assertions need the host's native artifacts; the IR
// assertions run everywhere.
const linked =
  process.platform === "linux" &&
  process.arch === "x64" &&
  existsSync(join(repoRoot, "packages/runtime-linux-x64-gnu/runtime-pack.json")) &&
  existsSync(join(repoRoot, "packages/llvm-linux-x64-gnu/bin/scriptc-llvm-codegen"));

let dir = "";

async function build(name: string, kind: "llvm" | "exe"): Promise<string> {
  const out = join(dir, `${name}.${kind}`);
  const result = await compile(join(fixtures, `${name}.ts`), {
    outDir: dir,
    outPath: out,
    outputKind: kind,
    strict: true,
    optimization: "release",
  });
  if (!result.ok)
    throw new Error(
      `${name}: ` + result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"),
    );
  return out;
}

/** The `_Root` bodies a module emits, one per instantiation that kept its own. */
function rootBodies(llvm: string): number {
  return [...llvm.matchAll(/^define [^\n]*@sc_bf_[A-Za-z0-9_.$]*_Root\(/gm)].length;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-generic-fold-size-"));
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("same-offset prop types emit one Root body; moved fields keep two", async () => {
  expect(rootBodies(await readFile(await build("sameoffset", "llvm"), "utf8"))).toBe(1);
  expect(rootBodies(await readFile(await build("distinct", "llvm"), "utf8"))).toBe(2);
  expect(rootBodies(await readFile(await build("single", "llvm"), "utf8"))).toBe(1);
});

describe.skipIf(!linked)("linked sizes", () => {
  let sizes: Map<string, number>;

  beforeAll(async () => {
    sizes = new Map();
    for (const name of ["single", "same", "distinct", "sameoffset"])
      sizes.set(name, (await stat(await build(name, "exe"))).size);
  });

  test("a same-offset second instantiation costs its own code only", () => {
    const single = sizes.get("single")!;
    expect(sizes.get("sameoffset")! - single).toBeLessThanOrEqual(4096);
    expect(sizes.get("same")! - single).toBeLessThanOrEqual(4096);
  });

  test("a second shape whose fields move keeps both bodies", () => {
    const single = sizes.get("single")!;
    expect(sizes.get("distinct")! - single).toBeGreaterThan(10_000);
  });
});
