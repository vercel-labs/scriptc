/* A library that can create a proxy installs scr_dyn_proxy_ops.c's table from
 * its initializer, and one that iterates an untyped array by index calls
 * scr_dyn_array_iter.c's steps: the library flavors and archive options must
 * carry both units or an embedder fails on scr_dyn_proxy_install and
 * scr_dyn_array_iter_fast at link time. Both the packed (plain) and C-source
 * (sanitized) library paths are built; the probe link is the regression check
 * and the plain probe runs the entry. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";
import { nmDefined } from "./nm-defined.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/library-mode/proxy-array-iter");
const outRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/library-proxy-array-iter");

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

const symbols = ["scr_dyn_proxy_install", "scr_dyn_array_iter_fast"];

describe("library proxy and untyped array iterator units", () => {
  test("the packed archive defines the proxy installer and the iterator steps", async () => {
    const { archive } = await build(false);
    const defined = nmDefined(archive);
    for (const symbol of symbols) expect(defined).toContain(symbol);
  });

  test("an embedder links the packed archive and runs the entry", async () => {
    const { archive, outDir } = await build(false);
    const bin = buildProbe(archive, outDir, false);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60000 });
    expect(run.status).toBe(0);
    const node = execFileSync(process.execPath, [join(fixtureDir, "oracle.mjs")], {
      encoding: "utf8",
    });
    expect(run.stdout).toBe("sum: 30\n");
    expect(run.stdout).toBe(node);
  });

  test("the sanitized archive defines both units and links", async () => {
    const { archive, outDir } = await build(true);
    const defined = nmDefined(archive);
    for (const symbol of symbols) expect(defined).toContain(symbol);
    buildProbe(archive, outDir, true);
  });
});
