import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { missingPackIcu } from "../scripts/pack-icu-check.mjs";

const repoRoot = join(import.meta.dirname, "../../..");

const flavor = (...sources: string[]) => ({
  optimization: "-O2",
  runtime_units: sources.map((source) => ({ source, predicate: true, variants: [] })),
});

test("a pack configured for built-in ICU needs its unit, archive and data", () => {
  const config = { icu: true };
  expect(
    missingPackIcu({
      config,
      flavors: { release: flavor("scr_context.c", "scr_string.c") },
      archives: [{ id: "libregexp" }],
      data: [],
    }),
  ).toEqual([
    "its release flavor has no scr_intl.c",
    "it has no icu archive",
    "it has no icu data",
  ]);
  expect(
    missingPackIcu({
      config,
      flavors: { release: flavor("scr_intl.c"), dev: flavor("scr_intl.c") },
      archives: [{ id: "icu" }],
      data: [{ path: "artifacts/icu/icudt78l.dat" }],
    }),
  ).toEqual([]);
});

test("a system-ICU pack needs both Intl units and its data", () => {
  const config = { icu: "system" };
  expect(
    missingPackIcu({
      config,
      flavors: { release: flavor("scr_intl.c") },
      data: [],
    }),
  ).toEqual(["its release flavor has no scr_intl_icu_system.c", "it has no icu data"]);
  expect(
    missingPackIcu({
      config,
      flavors: { release: flavor("scr_intl.c", "scr_intl_icu_system.c") },
      data: [{ path: "artifacts/icu/icudt78l.dat" }],
    }),
  ).toEqual([]);
  // A system-data build (SCRIPTC_DARWIN_ICU_DATA=system) ships no data.
  expect(
    missingPackIcu({
      config,
      flavors: { release: flavor("scr_intl.c", "scr_intl_icu_system.c") },
      data: [],
      systemOnlyData: true,
    }),
  ).toEqual([]);
});

test("library flavors and packs without an ICU choice are not checked", () => {
  expect(
    missingPackIcu({
      config: { icu: true },
      flavors: {
        release: flavor("scr_intl.c"),
        "library-release": flavor("scr_context.c"),
      },
      archives: [{ id: "icu" }],
      data: [{ path: "artifacts/icu/icudt78l.dat" }],
    }),
  ).toEqual([]);
  expect(missingPackIcu({ config: {}, flavors: { release: flavor("scr_context.c") } })).toEqual([]);
});

test("both macOS runtime packs build the pinned ICU and the build checks it", () => {
  for (const pack of ["runtime-darwin-arm64", "runtime-darwin-x64"]) {
    const build = readFileSync(join(repoRoot, "packages", pack, "scripts/build.mjs"), "utf8");
    expect(build).toContain("icu: true");
    expect(build).not.toContain('icu: "system"');
  }
  // The shared builder refuses to install a pack that promises Intl without
  // shipping it, so a release build of such a pack fails there.
  const builder = readFileSync(
    join(repoRoot, "packages/runtime-pack-common/scripts/build.mjs"),
    "utf8",
  );
  expect(builder).toContain("assertPackIcu(packageManifest.name");
});
