/* Guards the symbol-only fold's two address- or identity-sensitive cases.
 *
 * Weak-only records: two records that hold a number[] and a Key[] in the same
 * sorted field positions have identical allocation and teardown, so their
 * cycle-collector descriptors once folded — but their weak-analysis traces
 * visit different offsets, and the runtime caches a descriptor's weak trace by
 * its registry id. Folding them would run one layout's trace over the other.
 *
 * Function views: a widening conversion compares a closure's code against the
 * view adapter's body (`viewOf`). Two adapters with identical bodies must keep
 * distinct entries or one view is taken for the other and the wrong argument
 * checker runs.
 *
 * Both programs are differential (Node output) and the weak one also runs
 * sanitized when the host has the runtime pack. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/harness/fixtures/generic-symbol-fold");

const linked =
  process.platform === "linux" &&
  process.arch === "x64" &&
  existsSync(join(repoRoot, "packages/runtime-linux-x64-gnu/runtime-pack.json")) &&
  existsSync(join(repoRoot, "packages/llvm-linux-x64-gnu/bin/scriptc-llvm-codegen"));

let dir = "";

async function build(name: string, kind: "llvm" | "exe", sanitize = false): Promise<string> {
  const out = join(dir, `${name}.${kind}${sanitize ? ".san" : ""}`);
  const result = await compile(join(fixtures, `${name}.ts`), {
    outDir: dir,
    outPath: out,
    outputKind: kind,
    strict: true,
    optimization: "release",
    ...(kind === "exe" ? { sanitize } : {}),
  });
  if (!result.ok)
    throw new Error(
      `${name}: ` + result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"),
    );
  return out;
}

/** The weak-only descriptor of each `@sc_weak_traces` row, once each. */
function weakDescriptors(llvm: string): string[] {
  const table = llvm.split("\n").find((line) => line.startsWith("@sc_weak_traces = ")) ?? "";
  const rows = [
    ...table.matchAll(/\{ ptr, ptr \} \{ ptr (@[A-Za-z0-9_.$]+), ptr @[A-Za-z0-9_.$]+ \}/g),
  ];
  return [...new Set(rows.map((match) => match[1]!))];
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-symbol-fold-guards-"));
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("weak-only descriptors with different weak traces stay apart", async () => {
  const llvm = await readFile(await build("weak-swapped", "llvm"), "utf8");
  expect(llvm).toContain("@sc_weak_traces = private constant [2 x { ptr, ptr }]");
  // Two shapes, two descriptors: one registry id each, so each weak trace is
  // looked up for the layout it visits.
  expect(weakDescriptors(llvm)).toHaveLength(2);
  for (const descriptor of weakDescriptors(llvm))
    expect(llvm).toContain(`${descriptor} = internal global`);
});

test("a widening conversion keeps each view adapter's entry", async () => {
  const llvm = await readFile(await build("view-widening", "llvm"), "utf8");
  // `viewOf` compares the closure's code against the adapter body; two
  // adapters means two distinct compared entries, both defined.
  const compared = [
    ...new Set(
      [...llvm.matchAll(/icmp eq ptr %[A-Za-z0-9_.$]+, @([A-Za-z0-9_.$]+_impl)\b/g)].map(
        (match) => match[1]!,
      ),
    ),
  ];
  expect(compared.length).toBeGreaterThanOrEqual(2);
  for (const symbol of compared) expect(llvm).toContain(`@${symbol}(`);
});

describe.skipIf(!linked)("sanitized weak-collection run", () => {
  test("the weak analysis runs over both weak-only layouts", async () => {
    const binary = await build("weak-swapped", "exe", true);
    const native = spawnSync(binary, [], { encoding: "utf8", timeout: 120_000 });
    const oracle = spawnSync(
      process.execPath,
      ["--import", "tsx", join(fixtures, "weak-swapped.ts")],
      { encoding: "utf8", timeout: 120_000, cwd: repoRoot },
    );
    expect(oracle.status, oracle.stderr).toBe(0);
    expect(native.status, native.stderr).toBe(0);
    expect(native.stdout).toBe(oracle.stdout);
  });
});
