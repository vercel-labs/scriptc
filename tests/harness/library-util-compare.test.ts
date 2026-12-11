/* A library whose program compares checked-dynamic values with
 * util.isDeepStrictEqual names scr_util_is_deep_strict_equal from
 * scr_util_compare.c: the archive options must carry parseArgs (with the
 * symbol unit) or an embedder fails on the symbol at link time. Both the
 * packed (plain) and C-source (sanitized) library paths are built; the probe
 * link is the regression check and the plain probe runs both entries. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";
import { nmDefined } from "./nm-defined.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/library-mode/util-compare");
const outRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/library-util-compare");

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

describe("library util comparison unit", () => {
  test("the packed archive defines the comparison entry", async () => {
    const { archive } = await build(false);
    expect(nmDefined(archive)).toContain("scr_util_is_deep_strict_equal");
  });

  test("an embedder links the packed archive and runs both entries", async () => {
    const { archive, outDir } = await build(false);
    const bin = buildProbe(archive, outDir, false);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(0);
    const node = execFileSync(process.execPath, [join(fixtureDir, "oracle.mjs")], {
      encoding: "utf8",
    });
    expect(run.stdout).toBe("same: 1 different: 0\n");
    expect(run.stdout).toBe(node);
  });

  test("the sanitized archive defines the comparison entry and links", async () => {
    const { archive, outDir } = await build(true);
    expect(nmDefined(archive)).toContain("scr_util_is_deep_strict_equal");
    buildProbe(archive, outDir, true);
  });
});
