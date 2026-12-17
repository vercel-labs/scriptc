/* A library that casts a checked-dynamic record or runs instanceof on a
 * checked-dynamic value links scr_decl_adopt.c and scr_dyn_class_test.c: the
 * archive options must carry declAdopt and classTestPrototype or an embedder
 * fails on scr_dyn_decl_adopt / scr_dyn_class_test_prototype at link time.
 * Both the packed (plain) and C-source (sanitized) library paths are built;
 * the probe link is the regression check and the plain probe runs both. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";
import { nmDefined } from "./nm-defined.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/library-mode/dyn-linkage");
const outRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/library-dyn-linkage");

async function build(sanitize: boolean): Promise<{ archive: string; outDir: string }> {
  const tag = sanitize ? "san" : "plain";
  const outDir = join(outRoot, tag);
  mkdirSync(outDir, { recursive: true });
  const profile = JSON.parse(readFileSync(join(fixtureDir, "profile.json"), "utf8")) as {
    entry: string;
  };
  profile.entry = join(fixtureDir, profile.entry);
  const profilePath = join(outDir, "profile.json");
  writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  const result = await compileLibrary({ profilePath, outDir, sanitize });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  return { archive: result.archivePath, outDir };
}

function buildProbe(archive: string, outDir: string, sanitize: boolean): string {
  const bin = join(outDir, "probe");
  execFileSync("clang", [
    "-std=c11",
    ...(sanitize ? ["-fsanitize=address"] : []),
    join(fixtureDir, "probe.c"),
    archive,
    "-lm",
    "-o",
    bin,
  ]);
  return bin;
}

describe("library dynamic-linkage units", () => {
  test("the packed archive defines both dynamic units", async () => {
    const { archive } = await build(false);
    const symbols = nmDefined(archive);
    expect(symbols).toContain("scr_dyn_decl_adopt");
    expect(symbols).toContain("scr_dyn_class_test_prototype");
  });

  test("an embedder links the packed archive and runs both entries", async () => {
    const { archive, outDir } = await build(false);
    const bin = buildProbe(archive, outDir, false);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("cast: cast-ok");
    expect(run.stdout).toContain("is marker: 0");
  });

  test("the sanitized archive defines both units and links", async () => {
    const { archive, outDir } = await build(true);
    const symbols = nmDefined(archive);
    expect(symbols).toContain("scr_dyn_decl_adopt");
    expect(symbols).toContain("scr_dyn_class_test_prototype");
    buildProbe(archive, outDir, true);
  });
});
