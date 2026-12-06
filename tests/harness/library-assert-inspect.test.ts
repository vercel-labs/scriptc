/* A library whose program calls assert.ifError on a non-Error record selects
 * scr_inspect.c's SCR_ASSERT_INSPECT_OPS build: the library initializer calls
 * scr_inspect_install(), whose body only exists in that build. The archive
 * options must carry the same assertIfErrorDyn flag, or an embedder links
 * against an undefined scr_inspect_install. Both the packed (plain) and the
 * C-source (sanitized) library paths are exercised; the probe link is the
 * regression check, and the plain probe also runs the export. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";
import { nmDefined } from "./nm-defined.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/library-mode/assert-inspect");
const outRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/library-assert-inspect");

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

describe("library assert.ifError inspect build", () => {
  test("the archive defines scr_inspect_install (packed, plain)", async () => {
    const { archive } = await build(false);
    expect(nmDefined(archive)).toContain("scr_inspect_install");
  });

  test("an embedder links the packaged archive and renders a record", async () => {
    const { archive, outDir } = await build(false);
    const bin = buildProbe(archive, outDir, false);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("ifError got unwanted exception: { label: 'x', n: 7 }");
  });

  test("the sanitized archive defines scr_inspect_install and links", async () => {
    const { archive, outDir } = await build(true);
    expect(nmDefined(archive)).toContain("scr_inspect_install");
    buildProbe(archive, outDir, true);
  });
});
