import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  analyze,
  compile,
  resolveProvenanceSources,
  setProvenanceSources,
} from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/provenance");
const entry = join(fixtureDir, "cases/greet/main.ts");
/* Suite-flavor segment: the plain and SCRIPTC_SAN=1 suites both run these
 * same (unsanitized) builds and may run concurrently — the suite lock is
 * per flavor — so they must never share a build dir. */
const flavor = process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain";
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/provenance", flavor);

const EXPECTED = "hello, world\nHELLO, COMPILER!\nhello, chain!\n";

async function buildAndRun(
  name: string,
  program = entry,
  options: { strict?: boolean; npmStatic?: "auto" } = {},
): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, name);
  const result = await compile(program, { outPath, outDir, backend: "llvm", ...options });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  const { stdout } = await execFileAsync(outPath, [], { encoding: "utf8" });
  return stdout;
}

afterEach(() => {
  setProvenanceSources(null);
  delete process.env["SCRIPTC_PROVENANCE_MANIFEST"];
});

describe("provenance sources", () => {
  test("attested source compiles natively and byte-matches the published dist under Node", async () => {
    const node = await execFileAsync(process.execPath, [entry], { encoding: "utf8" });
    expect(node.stdout).toBe(EXPECTED);

    // The manifest maps greeter to its source tree and compiles it as program modules.
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest.json");
    const sources = await resolveProvenanceSources(entry);
    expect(sources.packages).toHaveLength(1);
    const pkg = sources.packages[0]!;
    expect(pkg.name).toBe("greeter");
    expect(pkg.version).toBe("1.2.3");
    expect(pkg.entries["greeter"]).toMatch(/attested-src\/greeter\/src\/index\.ts$/);
    setProvenanceSources(sources);
    const fromSource = await buildAndRun("greet-static");
    expect(fromSource).toBe(node.stdout);
  });

  test("maps a published dist/esm subpath to its unmodified TypeScript source", async () => {
    const subpathEntry = join(fixtureDir, "cases/echo/main.ts");
    const node = await execFileAsync("node", [subpathEntry], { encoding: "utf8" });
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest.json");
    const sources = await resolveProvenanceSources(subpathEntry);
    expect(sources.packages[0]?.entries["greeter/echo"]).toMatch(
      /attested-src\/greeter\/src\/echo\.ts$/,
    );
    setProvenanceSources(sources);
    expect(await buildAndRun("echo-static", subpathEntry)).toBe(node.stdout);
  });

  test("per-package attribution counts the source static; the @__PURE__ dead const elides", async () => {
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest.json");
    setProvenanceSources(await resolveProvenanceSources(entry));
    const { coverage } = analyze(entry);
    expect(coverage.preflightFailed).toBe(false);
    // No blockers anywhere: the dead const elided instead of fencing.
    expect(coverage.diagnostics).toHaveLength(0);
    expect(coverage.provenanceElided ?? []).toHaveLength(1);
    expect(coverage.provenanceElided![0]!.message).toContain("'Legacy'");
    // Attribution: every counted statement of the greeter source is
    // static (the elided declaration never counts — it lowers to nothing).
    const srcStats = [...(coverage.statsByFile ?? [])].filter(([f]) =>
      f.includes("attested-src/greeter/"),
    );
    expect(srcStats.length).toBeGreaterThan(0);
    for (const [, s] of srcStats) {
      expect(s.failed).toBe(0);
    }
  });

  test("a fetched source's ending-return fallthrough keeps its diagnostic", async () => {
    // The package is built without strictNullChecks, so its own tsc accepts
    // a body that can complete without returning, and Node answers undefined
    // when it does. scriptc's world reports TS2366; admitting that diagnostic
    // would lower the reachable fallthrough into the SC9002 unreachable trap.
    // The build must refuse the source instead (the typed return cannot carry
    // undefined).
    const caseEntry = join(fixtureDir, "cases/fallthrough/main.ts");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest.json");
    setProvenanceSources(await resolveProvenanceSources(caseEntry));
    await expect(buildAndRun("fallthrough-refused", caseEntry)).rejects.toThrow(
      /2366|ending return statement/,
    );
  });

  test("a chained member call on a recorded receiver compiles and matches Node", async () => {
    // provider-utils-shaped: an optional receiver whose checker interface
    // has no IR mapping while the value is a record whose `close` member is
    // a function, called on the tail of an optional chain from a closure.
    const caseEntry = join(fixtureDir, "cases/chained-close/main.ts");
    const node = await execFileAsync(process.execPath, [caseEntry], { encoding: "utf8" });
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest.json");
    setProvenanceSources(await resolveProvenanceSources(caseEntry));
    expect(await buildAndRun("chained-close", caseEntry)).toBe(node.stdout);
  });

  test("an unmappable source reports a note and uses native package resolution", async () => {
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(fixtureDir, "manifest-broken.json");
    const sources = await resolveProvenanceSources(entry);
    expect(sources.packages).toHaveLength(0);
    expect(sources.notes).toHaveLength(1);
    expect(sources.notes[0]).toContain("greeter");
    expect(sources.notes[0]).toContain("published package resolution used");
    setProvenanceSources(sources);

    expect(await buildAndRun("greet-published")).toBe(EXPECTED);
  });

  test("--strict compiles a mapped source's published dependency from its shipped JavaScript", async () => {
    // The mapped source (greeter's src/labeled.ts) imports greeter-dep at
    // run time; greeter-dep is installed only in the APP's node_modules
    // (tests/fixtures/provenance-published), never in the attested tree's
    // own realm. The resolution order under --strict: no attested source
    // exists, so the package compiles from its shipped JavaScript, typed by
    // the declarations the app's dependency mapping finds.
    const publishedEntry = join(repoRoot, "tests/fixtures/provenance-published/main.ts");
    const node = await execFileAsync(process.execPath, [publishedEntry], { encoding: "utf8" });
    expect(node.stdout).toBe("label: mapped\n");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(publishedEntry));
    expect(await buildAndRun("labeled-strict", publishedEntry, { strict: true })).toBe(node.stdout);
  });

  test("--strict --npm-static=auto still compiles a published dependency with no declarations", async () => {
    // The automatic selection refuses a package that ships no .d.ts of its
    // own and marks it judged. That refusal belongs to the auto policy, not
    // to the strict provenance lane: the package is selected and compiled
    // anyway, so the scout's packaging refusal (SC2013 "it ships no own .d.ts
    // declaration surface") is gone. The import itself stays the typed-import
    // error TypeScript's policy keeps for a bare import of a package with no
    // declarations (SC0001), which is pre-existing and also appears without
    // --npm-static=auto.
    const plainEntry = join(repoRoot, "tests/fixtures/provenance-published/plain.ts");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(plainEntry));
    const { coverage } = analyze(plainEntry, { strict: true, npmStatic: "auto" });
    expect(coverage.npmStatic?.find((entry) => entry.package === "plain-dep")).toEqual({
      package: "plain-dep",
      status: "static",
    });
    expect(coverage.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")).not.toContain(
      "it ships no own .d.ts declaration surface",
    );
  });

  test("--strict --npm-static=auto compiles a declaration-less published dependency end to end", async () => {
    // The auto policy selects nothing here (it refuses the package for
    // shipping no declarations of its own), so its scout is retained and the
    // strict lane then adds the package. The program is loaded again with
    // it: lowering the retained program would report the package static
    // without its implementation. The import resolves to the compiled
    // JavaScript (a dependency with no declaration mapping of its own), so
    // the call lowers and the output matches Node byte for byte.
    const plainEntry = join(repoRoot, "tests/fixtures/provenance-published/plain.ts");
    const node = await execFileAsync(process.execPath, [plainEntry], { encoding: "utf8" });
    expect(node.stdout).toBe("PLAIN: hi\n");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(plainEntry));
    expect(
      await buildAndRun("plain-strict-auto-e2e", plainEntry, { strict: true, npmStatic: "auto" }),
    ).toBe(node.stdout);
  });

  test("--strict --npm-static=auto compiles a typed published dependency end to end", async () => {
    // The same auto policy over a published dependency that does ship its
    // own declarations: selected by the scout or by the strict lane either
    // way, and byte-identical to Node.
    const publishedEntry = join(repoRoot, "tests/fixtures/provenance-published/main.ts");
    const node = await execFileAsync(process.execPath, [publishedEntry], { encoding: "utf8" });
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(publishedEntry));
    expect(
      await buildAndRun("labeled-strict-auto", publishedEntry, { strict: true, npmStatic: "auto" }),
    ).toBe(node.stdout);
  });

  test("--strict resolves a declaration-less subpath import to its own JavaScript entry", async () => {
    // plain-dep exports the same name from its root and from "./sub" with
    // different implementations, and ships no declarations. The subpath
    // import must bind to the subpath entry's function, not the root's.
    const subpathEntry = join(repoRoot, "tests/fixtures/provenance-published/subpath.ts");
    const node = await execFileAsync(process.execPath, [subpathEntry], { encoding: "utf8" });
    expect(node.stdout).toBe("PLAIN-SUB: hi\n");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(subpathEntry));
    expect(await buildAndRun("subpath-strict", subpathEntry, { strict: true })).toBe(node.stdout);
  });

  test("--strict resolves a subpath-only exports map that has no root entry", async () => {
    // sub-only-dep installs an exports map with only "./sub" and no "." at
    // all: Node resolves the subpath import, so the selection must probe the
    // imported specifier instead of requiring the package root to resolve
    // (which would refuse the package as having no runtime JS entry).
    const subpathEntry = join(repoRoot, "tests/fixtures/provenance-published/subpath-only.ts");
    const node = await execFileAsync(process.execPath, [subpathEntry], { encoding: "utf8" });
    expect(node.stdout).toBe("SUB-ONLY: hi\n");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(subpathEntry));
    expect(await buildAndRun("subpath-only-strict", subpathEntry, { strict: true })).toBe(
      node.stdout,
    );
  });

  test("--strict keeps an unexported subpath unresolved instead of the package root", async () => {
    // plain-dep exports "." and "./sub" but not "./missing". Node rejects that
    // import, so the selection must leave the specifier unresolved rather than
    // binding it to the package root, which would compile a call to a
    // different entry and quietly print "PLAIN: hi".
    const gappedEntry = join(repoRoot, "tests/fixtures/provenance-published/gapped.ts");
    await expect(
      execFileAsync(process.execPath, [gappedEntry], { encoding: "utf8" }),
    ).rejects.toThrow(/ERR_PACKAGE_PATH_NOT_EXPORTED|not defined by "exports"/);
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(gappedEntry));
    mkdirSync(outDir, { recursive: true });
    const result = await compile(gappedEntry, {
      outPath: join(outDir, "gapped-strict"),
      outDir,
      backend: "llvm",
      strict: true,
    });
    expect(result.ok).toBe(false);
    const messages = result.ok ? [] : result.diagnostics.map((d) => `${d.code} ${d.message}`);
    expect(messages).toContainEqual(
      expect.stringContaining("Cannot find module 'plain-dep/missing'"),
    );
    // A root fallback would instead answer index.js and report the missing
    // declaration of "…/plain-dep/index.js", silently compiling the call.
    expect(messages.join("\n")).not.toContain("plain-dep/index.js");
  });

  test("outside --strict the published dependency keeps today's refusal", async () => {
    // The default build does not compile shipped JavaScript: the value
    // import stays the SC2013 refusal that names the package, and the
    // island path is what strict refuses.
    const publishedEntry = join(repoRoot, "tests/fixtures/provenance-published/main.ts");
    process.env["SCRIPTC_PROVENANCE_MANIFEST"] = join(
      repoRoot,
      "tests/fixtures/provenance-published/manifest.json",
    );
    setProvenanceSources(await resolveProvenanceSources(publishedEntry));
    mkdirSync(outDir, { recursive: true });
    const result = await compile(publishedEntry, {
      outPath: join(outDir, "labeled-default"),
      outDir,
      backend: "llvm",
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.diagnostics.map((d) => `${d.code} ${d.message}`)).toContain(
      "SC2013 cannot compile npm package 'greeter-dep' statically: its implementation is not part of the compiled module graph",
    );
  });
});
