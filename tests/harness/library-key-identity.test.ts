/* A library build links the adoption unit (libraryArchiveFeatures), so a
 * dynamic value taken as a native collection key keeps its identity there:
 * the conversion adopts the value instead of storing a copy no other name
 * shares. The emitted library carries the adopting key conversion, the
 * archive links the unit it calls, and the built library answers what Node's
 * Set answers for the fixture's program. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixture = join(repoRoot, "tests/library-mode/key-identity");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/library-key-identity");

test(
  "a library key conversion adopts the value and keeps one key",
  { timeout: 300_000 },
  async () => {
    mkdirSync(outDir, { recursive: true });
    const profile = JSON.parse(readFileSync(join(fixture, "profile.json"), "utf8"));
    profile.entry = join(fixture, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const archive = join(outDir, "lib.lib.a");
    const llvm = readFileSync(join(outDir, "lib.lib.ll"), "utf8");
    // The key conversion adopts (scr_dyn_adopt_key), and the refusal helper
    // the library used to carry without the adoption unit is gone.
    expect(llvm).toContain("scr_dyn_adopt_key");
    expect(llvm).not.toContain("cannot be adopted as the key type");
    // The archive links the adoption unit: the symbol is defined by one of
    // its own objects (the probe below links the archive without an extra
    // adoption library). Mach-O `nm` prefixes C symbols with an underscore,
    // so the definition reads `T _scr_dyn_adopt_key` on macOS.
    expect(execFileSync("nm", [archive], { encoding: "utf8" })).toMatch(
      /\bT _?scr_dyn_adopt_key\b/,
    );

    // The built library's answer, compared with Node's answer for the same
    // program: the same object added twice is one Set key.
    const probe = join(outDir, "probe");
    execFileSync("clang", ["-std=c11", join(fixture, "probe.c"), archive, "-lm", "-o", probe]);
    const native = execFileSync(probe, [], { encoding: "utf8" });
    const node = execFileSync(process.execPath, [join(fixture, "oracle.mjs")], {
      encoding: "utf8",
    });
    expect(native).toBe("size: 1\n");
    expect(native).toBe(node);
  },
);
