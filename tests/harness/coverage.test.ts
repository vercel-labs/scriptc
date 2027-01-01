import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  analyze,
  compile,
  coverageEnvelope,
  coveragePasses,
  renderCoverage,
  renderExplainDynamic,
  renderExplainIsland,
} from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixture = (name: string) => join(repoRoot, "tests/coverage-fixtures", name);

function report(path: string): string {
  const { coverage } = analyze(path);
  return renderCoverage(
    { ...coverage, file: coverage.file.replace(repoRoot + "/", "") },
    { root: repoRoot },
  );
}

test("mixed program: percentage and grouped blockers", async () => {
  await expect(report(fixture("mixed.ts"))).toMatchFileSnapshot("__snapshots__/coverage-mixed.txt");
});

test("a package refused for a run-time-computed require reports as an island, not SC2013", async () => {
  // A build under the default auto policy islands a refused package on its
  // first load (executable/prepare.ts refusalIslands), so coverage reports it
  // in the island section with the class and reason that path gives
  // (node-islands/classify.ts classifyRefusal) instead of failing preflight.
  const text = report(fixture("island-refused-create-require/main.mjs"));
  // The island section names the package with the build's class and rule...
  expect(text).toContain("runtime  dyn-loader@1.0.0");
  expect(text).toContain("R1.2");
  expect(text).toContain("--explain-island");
  // ...and it is not a blocker: the build islands it on its first load.
  expect(text).not.toContain("cannot compile npm package");
});

test("unsupported operations appear as native compilation blockers", async () => {
  // constructs no flag fixes stay under "blockers".
  await expect(report(fixture("dynamic-mix.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-dynamic-mix.txt",
  );
});

test("a contract a build rejects blocks coverage", () => {
  // The frontend compiles the program, but a build's contract check refuses
  // it: a possibly-missing element widens a NoThrow function's parameter,
  // whose read can throw. Coverage runs the same check, so the gate that
  // reported the program fully static now fails it.
  const { coverage } = analyze(fixture("contract-nothrow.ts"));
  expect(coverage.diagnostics.map((d) => d.code)).toContain("SC7001");
  expect(coveragePasses(coverage, "dynamic")).toBe(false);
});

test("an interface extending a class with a Symbol.toStringTag getter maps as its class", () => {
  // projects/scriptc-gaps msg_ecdb2388: `export function f(b: B): B` with
  // `interface B extends A {}` and `get [Symbol.toStringTag]()` on A was
  // refused SC2001 naming no member on canary (this analyzer's static tier);
  // the class view finds the symbol-keyed member on the base's property list.
  const program = fixture("interface-extends-class-tostringtag.ts");
  for (const options of [{}, { tier: "static-only" as const }]) {
    const { coverage } = analyze(program, options);
    expect(coverage.diagnostics).toEqual([]);
    expect(coverage.preflightFailed).toBe(false);
  }
});

test("unreached blockers report in their own group", async () => {
  // Bodies nothing on the entry path reaches lower only for analysis:
  // their blockers render dim, under "in unreached code" — and the same
  // program BUILDS (the differential dead-strip tests pin that side).
  await expect(report(fixture("unreached.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-unreached.txt",
  );
});

test("WebAssembly modules the build can see report with their sources", async () => {
  // A resolved path, a resolved .so shared library and an inline literal
  // (glue.js), a packaged .wasm (wasm-fixture-pkg), and package.json's
  // scriptc.wasm list. A resolved .so that is not a module is not reported.
  await expect(report(fixture("wasm/main.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-wasm.txt",
  );
  const { coverage } = analyze(fixture("wasm/main.ts"), { wasm: [fixture("wasm/add.wasm")] });
  const modules = coverage.wasmModules ?? [];
  expect(
    modules.map((m) => [
      m.path?.replace(repoRoot + "/", "") ?? "inline",
      m.status,
      m.unsupported,
      m.sources.map((s) => s.kind),
    ]),
  ).toEqual([
    ["inline", "valid", [], ["inline"]],
    ["tests/coverage-fixtures/wasm/add.wasm", "valid", [], ["path", "config"]],
    ["tests/coverage-fixtures/wasm/ext.so", "valid", [], ["path"]],
    [
      "tests/coverage-fixtures/wasm/node_modules/wasm-fixture-pkg/lib/core.wasm",
      "invalid",
      [],
      ["package"],
    ],
    ["tests/coverage-fixtures/wasm/build/generated.wasm", "valid", [], ["config"]],
  ]);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test" });
  expect(envelope.wasmModules?.map((m) => m.sha256.length)).toEqual([64, 64, 64, 64, 64]);
});

test("divergences report as warnings, never as blockers", async () => {
  const { coverage } = analyze(fixture("divergences.ts"));
  expect(coverage.diagnostics).toEqual([]);
  expect((coverage.divergences ?? []).map((d) => d.code)).toEqual([
    // The target that adds an optional property still copies. The narrower
    // parameter and binding keep one object (a view), so they report
    // nothing.
    "SC6001",
    "SC6002",
    "SC6003",
    "SC6004",
    // The key-order pass: the spread that keeps the type from recording
    // each value's order.
    "SC6014",
  ]);
  expect(coveragePasses(coverage, "blockers")).toBe(true);
  expect(coveragePasses(coverage, "divergences")).toBe(false);
  await expect(report(fixture("divergences.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-divergences.txt",
  );
});

test("record width copies report at every storing site", async () => {
  const { coverage } = analyze(fixture("width-copies.ts"));
  expect(coverage.diagnostics).toEqual([]);
  // Two sites still copy: a parameter whose type adds an optional property,
  // and an array element store (a collection holds the record by value).
  // The empty record type has no field to copy into, so its binding holds
  // the object itself and `===` is true, as under Node. The narrower
  // parameter, the later assignment and the assertions keep one object: the
  // narrower name is a view of the original record, so their writes reach it
  // (as do the views at the end of the fixture).
  expect((coverage.divergences ?? []).map((d) => d.code)).toEqual(["SC6001", "SC6001"]);
  await expect(report(fixture("width-copies.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-width-copies.txt",
  );
});

test("a Node island value converted to a native type reports as a copy", async () => {
  // SC6007: an assertion to an array and to a record a view cannot hold (it
  // declares a Date), the same through a `const`, a typed binding of an
  // `any`, a typed callback parameter the callback writes through, and an
  // island Map keyed by that record type. A record of unknown members, a
  // structuredClone, a value no island made, a read-only parameter and a Map
  // of scalars report nothing, and neither does any of the forms with a
  // record type that becomes a view of the island's object.
  const entry = fixture("island-copies/main.ts");
  const { coverage } = analyze(entry);
  expect(coverage.stats.statementsFailed).toBe(0);
  const source = readFileSync(entry, "utf8");
  const lineOf = (offset: number): number => source.slice(0, offset).split("\n").length;
  expect((coverage.divergences ?? []).map((d) => [d.code, lineOf(d.loc.start)])).toEqual([
    ["SC6007", 12],
    ["SC6007", 13],
    ["SC6007", 15],
    ["SC6007", 16],
    ["SC6007", 17],
    ["SC6007", 20],
  ]);
  expect(coveragePasses(coverage, "blockers")).toBe(true);
  expect(coveragePasses(coverage, "divergences")).toBe(false);
  await expect(report(entry)).toMatchFileSnapshot("__snapshots__/coverage-island-copies.txt");
});

test("a key order the compiler does not follow reports where the type is observed", () => {
  // SC6014 from the key-order pass, once per record type: a spread that
  // also sets an optional key its source lacks (in a type built in two
  // orders), and Object.assign adding two optional keys from a source whose
  // key order is only known at run time. Object.assign from a literal,
  // path-dependent assignments and literals in two orders are followed per
  // value, a type with one order needs nothing, and a type whose order the
  // program never observes is not reported.
  const entry = fixture("key-order-untraced.ts");
  const { coverage } = analyze(entry);
  expect(coverage.stats.statementsFailed).toBe(0);
  const source = readFileSync(entry, "utf8");
  const lineOf = (offset: number): number => source.slice(0, offset).split("\n").length;
  expect((coverage.divergences ?? []).map((d) => [d.code, lineOf(d.loc.start)])).toEqual([
    ["SC6014", 14],
    ["SC6014", 122],
    ["SC6014", 27],
  ]);
  expect(coveragePasses(coverage, "blockers")).toBe(true);
  expect(coveragePasses(coverage, "divergences")).toBe(false);
});

test("ordinary code reports no divergence", () => {
  const { coverage } = analyze(fixture("no-divergences.ts"));
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.divergences ?? []).toEqual([]);
});

test("likely-hot functions with untyped values report as a performance warning", async () => {
  const { coverage } = analyze(fixture("dynamic-tier/hot.js"));
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.divergences ?? []).toEqual([]);
  expect((coverage.performance ?? []).map((d) => d.code)).toEqual(["SC6101"]);
  // Not a blocker or a divergence: only --fail-on=dynamic fails on it.
  expect(coveragePasses(coverage, "divergences")).toBe(true);
  expect(coveragePasses(coverage, "dynamic")).toBe(false);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test" });
  expect(envelope.diagnostics.map((d) => [d.code, d.category, d.severity])).toEqual([
    ["SC6101", "performance", "warning"],
  ]);
  await expect(report(fixture("dynamic-tier/hot.js"))).toMatchFileSnapshot(
    "__snapshots__/coverage-dynamic-tier.txt",
  );
});

test("the performance warning names the untyped value of each function", () => {
  const { coverage } = analyze(fixture("dynamic-tier/typed-hot.ts"));
  expect(coverage.performance?.[0]?.message.split("\n")).toEqual([
    "4 functions that likely run often use untyped values, which runs slower than typed code:",
    "  regionTotals (typed-hot.ts:5): a for…of loop over `any`, because `items` is `any`",
    "  entryCount (typed-hot.ts:26): a for…of loop over `any`, because `key` is `any`",
    "  countRegions (typed-hot.ts:11): a `for` loop over `unknown`, because `parsed` holds an untyped `JSON.parse` result",
    "  weights (typed-hot.ts:18): a `for` loop over `any`, because `rows` is `any`",
  ]);
});

test("coverage --explain-dynamic names likely-hot functions and their constructs", () => {
  const { coverage, sourceTexts } = analyze(fixture("dynamic-tier/typed-hot.ts"), {
    explainDynamic: true,
  });
  const explained = renderCoverage(
    { ...coverage, file: coverage.file.replace(repoRoot + "/", "") },
    { root: repoRoot, sourceTexts },
  );
  expect(explained).toContain("untyped and likely hot");
  expect(explained).toContain("regionTotals (typed-hot.ts:5): a for…of loop over `any`");
  expect(explained).toContain("countRegions (typed-hot.ts:11): a `for` loop over `unknown`");
});

test("--explain-dynamic names the crossing that demotes a class", () => {
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      scriptcCli,
      "coverage",
      fixture("dynamic-tier/class-crossing.ts"),
      "--strict",
      "--explain-dynamic",
    ],
    { cwd: repoRoot, encoding: "utf8", env: { ...process.env, SCRIPTC_NO_CACHE: "1" } },
  );
  expect(run.status).toBe(1);
  // The generated helper's line is longer than the blocker header's cap;
  // --explain-dynamic prints it whole, ending at the crossing site.
  expect(run.stdout).toContain(
    "an instance of `Box` flows into an `any` parameter `value` at class-crossing.ts:18",
  );
  // The typed method bodies are not demoted by the crossing.
  expect(run.stdout).not.toContain("Box.add");
});

test("TextDecoder and TextEncoder construction stays in the static tier", () => {
  const { coverage } = analyze(fixture("dynamic-tier/text-codec.ts"), { explainDynamic: true });
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.performance).toBeUndefined();
  const dynamic = (coverage.tiers?.dynamicFunctions ?? []).map((fn) => fn.name);
  expect(dynamic).not.toContain("makeDefault");
  expect(dynamic).not.toContain("makeDecoder");
  expect(dynamic).not.toContain("makeConfigured");
  expect(dynamic).not.toContain("makeEncoder");
});

test("untyped setup code that runs once reports no performance warning", () => {
  const { coverage } = analyze(fixture("dynamic-tier/quiet.ts"));
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.performance).toBeUndefined();
  expect(coveragePasses(coverage, "dynamic")).toBe(true);
});

test("the performance warning names function expressions as the source does", () => {
  const { coverage } = analyze(fixture("dynamic-tier/function-names.js"));
  expect(coverage.performance?.[0]?.message.split("\n").slice(1)).toEqual([
    "  sum (function-names.js:5): a `for` loop over `any`, because the file is untyped JavaScript",
    "  count (function-names.js:13): a `for` loop over `any`, because the file is untyped JavaScript",
    "  scale (function-names.js:20): a `for` loop over `any`, because the file is untyped JavaScript",
    "  anonymous function (function-names.js:27): a `for` loop over `any`, because the file is untyped JavaScript",
  ]);
});

test("the performance warning names neither type names nor generated helpers", () => {
  const { coverage } = analyze(fixture("dynamic-tier/unnamed.ts"));
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.performance).toBeUndefined();
});

test("a shared catch helper's classes do not blame a typed loop", () => {
  const { coverage } = analyze(fixture("dynamic-tier/unnamed.ts"));
  const entries = coverage.strictDynamic?.dynamicTier?.entries ?? [];
  const readEntries = entries.find((entry) => entry.name === "readEntries");
  expect(readEntries).toBeDefined();
  // `readEntries` uses the same %caught helper as the ReadError throw in
  // `readAll`; that helper's class must not be attributed to this loop.
  expect(readEntries?.cause?.kind).not.toBe("class-crossing");
});

test("dynamic-tier code in npm packages is summarized by package", () => {
  const { coverage } = analyze(fixture("dynamic-tier/package/main.ts"));
  expect(coverage.performance?.[0]?.message.split("\n")).toEqual([
    "1 function that likely runs often uses untyped values, which runs slower than typed code:",
    "  sumAmounts (main.ts:6): a for…of loop over `any`, because `rows` is `any`",
    "  untyped code in npm packages: untyped-lib (1 function)",
  ]);
});

test("statements of a signature-blocked function count as not static", () => {
  const { coverage } = analyze(fixture("blocked-signature.ts"));
  const un = coverage.unreached?.stats;
  expect(coverage.stats.functionsSkipped + (un?.functionsSkipped ?? 0)).toBe(1);
  // Two top-level statements plus the four the blocked body holds.
  expect(coverage.stats.statementsTotal + (un?.statementsTotal ?? 0)).toBe(6);
  expect(coverage.stats.statementsFailed + (un?.statementsFailed ?? 0)).toBe(5);
});

test("the body of a signature-blocked function reports its diagnostics", () => {
  const { coverage } = analyze(fixture("blocked-signature-body.ts"));
  const sites = (diags: readonly { code: string; message: string }[]) =>
    diags.map((d) => `${d.code} ${d.message}`).sort();
  // measure is called: its body's diagnostics join the reached ones.
  expect(sites(coverage.diagnostics)).toEqual([
    "SC2004 uses of 'extra' inherit the blocker on its declaration",
    "SC2004 uses of 'measure' inherit the blocker on its declaration",
    "SC2004 uses of 'target' inherit the blocker on its declaration",
    "SC2020 'BigInt64Array<ArrayBuffer>' is part of the standard library types but has no scriptc lowering yet",
    "SC2020 'new BigInt64Array' is part of the standard library types but has no scriptc lowering yet",
  ]);
  // Nothing calls unused or described: their signatures and bodies report
  // as unreached. described's declared `this` is its receiver, so
  // `this.label` reports nothing.
  expect(sites(coverage.unreached?.diagnostics ?? [])).toEqual([
    "SC2004 uses of 'extra' inherit the blocker on its declaration",
    "SC2004 uses of 'target' inherit the blocker on its declaration",
    "SC2020 'BigInt64Array<ArrayBuffer>' is part of the standard library types but has no scriptc lowering yet",
    "SC2020 'BigInt64Array<ArrayBuffer>' is part of the standard library types but has no scriptc lowering yet",
    "SC2020 'new BigInt64Array' is part of the standard library types but has no scriptc lowering yet",
  ]);
  // The bodies' statements still count once each, as not static.
  const un = coverage.unreached?.stats;
  expect(coverage.stats.functionsSkipped + (un?.functionsSkipped ?? 0)).toBe(3);
  expect(coverage.stats.statementsTotal + (un?.statementsTotal ?? 0)).toBe(7);
  expect(coverage.stats.statementsFailed + (un?.statementsFailed ?? 0)).toBe(7);
});

test("deferred fences in a module's top-level code report as running at startup", () => {
  const { coverage, sourceTexts } = analyze(fixture("startup-fences.js"));
  expect(
    (coverage.runtimeFences ?? []).map((d) => [d.code, d.loc.start, d.startup === true]),
  ).toEqual([
    ["SC1090", expect.any(Number), true],
    ["SC1090", expect.any(Number), false],
  ]);
  const out = report(fixture("startup-fences.js"));
  expect(out).toMatch(
    /runs at startup {3}1 site .*\n.*'instanceof' right-hand sides other than classes declared in the program\n\s+at tests\/coverage-fixtures\/startup-fences\.js:5:30/,
  );
  expect(out).toMatch(
    /deferred to runtime {3}1 site .*\n.*'instanceof' right-hand sides other than classes declared in the program\n\s+at tests\/coverage-fixtures\/startup-fences\.js:7:27/,
  );
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.diagnostics.map((d) => [d.scope, d.line, d.startup])).toEqual([
    ["deferred", 5, true],
    ["deferred", 7, undefined],
  ]);
});

test("--coverage=reached reports the entry path without an unreached group", () => {
  const path = fixture("unreached.ts");
  const full = analyze(path).coverage;
  const { coverage, sourceTexts } = analyze(path, { coverage: "reached" });
  expect(coverage.reachedOnly).toBe(true);
  expect(coverage.unreached).toBeUndefined();
  // The totals count reached statements only.
  expect(coverage.stats).toEqual(full.stats);
  expect(coverage.diagnostics).toEqual([]);
  const out = renderCoverage(coverage, { root: repoRoot });
  expect(out).toContain(
    "note  unreached code was not analyzed; the totals count reached statements only and are not comparable with a full report",
  );
  expect(out).not.toContain("in unreached code");
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.coverageMode).toBe("reached");
  expect(envelope.diagnostics.map((d) => d.scope)).not.toContain("unreached");
});

test("--coverage=reached still reports the blocked bodies it reaches", () => {
  const { coverage } = analyze(fixture("blocked-signature-body.ts"), { coverage: "reached" });
  const full = analyze(fixture("blocked-signature-body.ts")).coverage;
  const sites = (diags: readonly { code: string; message: string }[]) =>
    diags.map((d) => `${d.code} ${d.message}`).sort();
  expect(sites(coverage.diagnostics)).toEqual(sites(full.diagnostics));
  // measure is called, so its four statements count here; unused and
  // described are unreached and are not analyzed.
  expect(coverage.stats.functionsSkipped).toBe(1);
  expect(coverage.stats.statementsTotal).toBe(4);
  expect(coverage.stats.statementsFailed).toBe(4);
  expect(coverage.unreached).toBeUndefined();
});

test("CLI: --coverage=reached is a coverage option with two values", () => {
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", scriptcCli, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    });
  const reached = run("coverage", fixture("unreached.ts"), "--coverage=reached");
  expect(reached.status).toBe(0);
  expect(reached.stdout).toContain("unreached code was not analyzed");
  expect(reached.stdout).not.toContain("in unreached code");
  const full = run("coverage", fixture("unreached.ts"), "--coverage=full");
  expect(full.stdout).toContain("in unreached code");
  expect(full.stdout).not.toContain("unreached code was not analyzed");
  const unknown = run("coverage", fixture("unreached.ts"), "--coverage=partial");
  expect(unknown.status).toBe(1);
  expect(unknown.stderr).toContain('unknown --coverage value "partial" (supported: full, reached)');
  // The explanation needs the unreached remainder.
  const explained = run(
    "coverage",
    fixture("unreached.ts"),
    "--coverage=reached",
    "--explain-dynamic",
  );
  expect(explained.status).toBe(1);
  expect(explained.stderr).toContain(
    "--coverage=reached cannot be combined with --explain-dynamic",
  );
  const build = run("build", fixture("unreached.ts"), "--coverage=reached");
  expect(build.status).toBe(1);
  expect(build.stderr).toContain("--coverage is a coverage option");
});

test("a failed unreached JavaScript statement is always explained", () => {
  const { coverage } = analyze(fixture("unreached-js-fence.js"));
  const failed =
    coverage.stats.statementsFailed + (coverage.unreached?.stats.statementsFailed ?? 0);
  expect(failed).toBe(1);
  const explained = [
    ...coverage.diagnostics,
    ...(coverage.runtimeFences ?? []),
    ...(coverage.unreached?.diagnostics ?? []),
    ...(coverage.unreached?.runtimeFences ?? []),
  ];
  expect(explained.map((d) => d.code)).toEqual(["SC1090"]);
  expect(report(fixture("unreached-js-fence.js"))).toContain(
    "at tests/coverage-fixtures/unreached-js-fence.js:7:",
  );
});

test("blocker groups carry a location and a hint", () => {
  const out = report(fixture("mixed.ts"));
  expect(out).toMatch(/at tests\/coverage-fixtures\/mixed\.ts:\d+:\d+/);
  expect(out).toContain("hint: ");
});

test("TypeScript errors caused by scriptc's type world say so", () => {
  const { coverage, sourceTexts } = analyze(fixture("type-world/main.ts"));
  expect(coverage.preflightFailed).toBe(true);
  const world = coverage.diagnostics.filter((d) => d.code === "SC0001" && d.typeWorld === true);
  expect(world.map((d) => d.hint)).toEqual([
    expect.stringContaining('ES2025 library regardless of the project\'s "lib"'),
    expect.stringContaining("'Deno' is another runtime's global"),
  ]);
  const out = renderCoverage(coverage, { sourceTexts });
  expect(out).toContain("come from scriptc's type world");
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.phase).toBe("preflight");
  expect(envelope.diagnostics.every((d) => d.category === "environment")).toBe(true);
});

test("coercing parseFloat and Number.parse* calls name their argument condition", () => {
  const { coverage } = analyze(fixture("parse-coercions.ts"));
  expect(coverage.diagnostics.map((d) => [d.code, d.message])).toEqual([
    ["SC2012", "'parseFloat' with a 'boolean' argument cannot compile statically"],
    ["SC2012", "'Number.parseInt' with a 'number' argument cannot compile statically"],
  ]);
  for (const d of coverage.diagnostics) expect(d.hint).toContain("convert the argument explicitly");
});

test("the diagnostics envelope is versioned and located", () => {
  const { coverage, sourceTexts } = analyze(fixture("mixed.ts"));
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope).toMatchObject({
    schema: "scriptc-diagnostics",
    schemaVersion: 1,
    command: "coverage",
    success: false,
    phase: "compile",
    stats: { statementsTotal: 13, statementsStatic: 12, statementsFailed: 1, percentStatic: 92 },
  });
  expect(envelope.groups).toHaveLength(1);
  expect(envelope.diagnostics[0]).toMatchObject({
    code: "SC1031",
    category: "unsupported",
    severity: "error",
    scope: "reached",
    line: 13,
    column: 7,
    group: envelope.groups[0]!.id,
  });
  expect(envelope.diagnostics[0]!.hint.length).toBeGreaterThan(0);
});

test("type claims list the checked conversions that trust an unverified type", async () => {
  // One of each: parsed data under an assertion, a value through `any`, a
  // Node island's values (one read twice, one of a type no island object
  // converts to, one declared `any`), a function the island calls, and a
  // package compiled from its JavaScript, and an assertion over a value the
  // build holds dynamically. The read `size` guards with `typeof` is not a
  // claim; the one `late` makes before its test is.
  const entry = fixture("node-islands-type-claims/main.ts");
  await expect(report(entry)).toMatchFileSnapshot("__snapshots__/coverage-type-claims.txt");
  const { coverage, sourceTexts } = analyze(entry);
  expect(coverage.diagnostics).toEqual([]);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  const claims = envelope.typeClaims ?? [];
  expect(
    claims.map((g) => [
      g.kind,
      g.declaration?.selector ?? g.declaration?.name ?? g.package?.name ?? g.claimed[0],
      g.count,
      g.sites.map((s) => s.line),
    ]),
  ).toEqual([
    // Throws whenever it runs: first, whatever its count.
    ["island", "started()", 1, [32]],
    // A conversion whose failure the program would not see: second.
    ["parsed", "{ name: string; retries: number }", 3, [52, 14, 15]],
    ["island", "Session.ttl", 2, [26, 27]],
    ["parsed", "number", 2, [18, 19]],
    ["island", "each(visit)", 1, [28]],
    ["island", "label()", 1, [35]],
    // `load("p") as Loaded` is a view of the island's object: the claim is
    // where the program reads a member of it.
    ["island", "load()", 1, [35]],
    // `table(2) as Catalog`; `entries`, read back under its declared type,
    // is not listed.
    ["untyped", "{ a: { n: number } }", 1, [45]],
    // `late` converts before it tests the kind: the test guards nothing.
    ["untyped", "number", 1, [62]],
    // A compiled package's own conversions: after the program's.
    ["package", "tc-native", 1, [9]],
  ]);
  expect(claims[0]).toMatchObject({
    nativeOnly: 1,
    declaration: {
      package: "tc-island",
      version: "3.1.0",
      at: "index.d.ts:8",
      declaredType: "Date",
    },
  });
  // `readEntry` converts inside a try whose handler ignores the error, and a
  // record cast of parsed data is adopted where it does not fit the type
  // instead of throwing, so the conversions at 14 and 15 fail unseen too.
  expect(claims[1]!.swallowed?.map((s) => s.line)).toEqual([52, 14, 15]);
  expect(claims[2]!.fix).toContain("scriptc types patch tc-island Session.ttl '<type>'");
  expect(claims[4]).toMatchObject({ callbacks: 1, claimed: ["(string, number) => void"] });
  expect(claims[8]).toMatchObject({ binding: { name: "value", line: 61 } });
  expect(claims[9]).toMatchObject({
    package: { name: "tc-native", version: "1.4.2" },
    declarations: [{ selector: "width()", at: "index.js:8", declaredType: "number", count: 1 }],
  });
  expect(claims[7]).toMatchObject({ asserted: 1, binding: { name: "table()", line: 40 } });
  // Never a blocker; its own gate.
  expect(coveragePasses(coverage, "blockers")).toBe(true);
  expect(coveragePasses(coverage, "type-claims")).toBe(false);
});

test("a program that converts only its own values reports no type claims", () => {
  for (const name of ["no-divergences.ts", "width-copies.ts", "divergences.ts"]) {
    const { coverage } = analyze(fixture(name));
    expect(coverage.typeClaims, name).toBeUndefined();
    expect(coveragePasses(coverage, "type-claims"), name).toBe(true);
  }
});

test("CLI: --print=diagnostics and --fail-on set the output and exit status", () => {
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", scriptcCli, "coverage", ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    });
  const plain = run(fixture("mixed.ts"));
  expect(plain.status).toBe(0);
  const gated = run(fixture("mixed.ts"), "--fail-on=blockers");
  expect(gated.status).toBe(1);
  const json = run(fixture("mixed.ts"), "--print=diagnostics", "--fail-on=blockers");
  expect(json.status).toBe(1);
  const envelope = JSON.parse(json.stdout) as { schemaVersion: number; success: boolean };
  expect(envelope).toMatchObject({ schemaVersion: 1, success: false });
  expect(run(fixture("divergences.ts"), "--fail-on=blockers").status).toBe(0);
  expect(run(fixture("divergences.ts"), "--fail-on=divergences").status).toBe(1);
  expect(run(fixture("node-islands-type-claims/main.ts"), "--fail-on=blockers").status).toBe(0);
  expect(run(fixture("node-islands-type-claims/main.ts"), "--fail-on=type-claims").status).toBe(1);
  // Unreached blockers cannot fail a build, so they never fail the gate.
  expect(run(fixture("unreached.ts"), "--fail-on=blockers").status).toBe(0);
  const bad = run(fixture("mixed.ts"), "--fail-on=everything");
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain('unknown --fail-on value "everything"');
});

test("CLI: build --print=diagnostics reports failures and divergence warnings as JSON", () => {
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-build-envelope-"));
  try {
    const build = (file: string, ...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          scriptcCli,
          "build",
          file,
          "--emit=ir",
          "-o",
          join(outDir, "out.ir.json"),
          ...args,
        ],
        { cwd: repoRoot, encoding: "utf8", env: { ...process.env, SCRIPTC_NO_CACHE: "1" } },
      );
    const failed = build(fixture("mixed.ts"), "--print=diagnostics");
    expect(failed.status).toBe(1);
    expect(JSON.parse(failed.stdout)).toMatchObject({
      command: "build",
      success: false,
      phase: "compile",
      diagnostics: [{ code: "SC1031", line: 13, column: 7 }],
    });
    const warned = build(fixture("divergences.ts"), "--print=diagnostics");
    expect(warned.status).toBe(0);
    const envelope = JSON.parse(warned.stdout) as {
      success: boolean;
      artifact: string;
      diagnostics: { code: string; severity: string }[];
    };
    expect(envelope.success).toBe(true);
    expect(envelope.artifact).toBe(join(outDir, "out.ir.json"));
    expect(envelope.diagnostics.map((d) => d.severity)).toEqual(Array(5).fill("warning"));
    const human = build(fixture("divergences.ts"));
    expect(human.status).toBe(0);
    expect(human.stderr).toContain("warning SC6001");
    expect(human.stderr).toContain("5 warnings: the program compiled");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("coverage counts the statements of dynamic-tier functions", async () => {
  expect(analyze(join(repoRoot, "tests/corpus/400-fib.ts")).coverage.stats.statementsDynamic).toBe(
    0,
  );
  const { coverage, sourceTexts } = analyze(fixture("tier-demotions.ts"));
  expect(coverage.stats.statementsDynamic).toBe(1);
  expect(coverage.tiers).toBeUndefined();
  expect(coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts }).stats).toMatchObject({
    statementsTotal: 5,
    statementsStatic: 3,
    statementsDynamic: 1,
    statementsFailed: 2,
  });
  await expect(report(fixture("tier-demotions.ts"))).toMatchFileSnapshot(
    "__snapshots__/coverage-tier-demotions.txt",
  );
});

test("--explain-dynamic attributes each refusal to the unit the dynamic tier would take", async () => {
  const { coverage, sourceTexts } = analyze(fixture("tier-demotions.ts"), { explainDynamic: true });
  const tiers = coverage.tiers!;
  expect(tiers.mode).toBe("auto");
  expect(tiers.statementsDynamic).toBe(1);
  expect(tiers.dynamicFunctions.map((fn) => fn.name)).toContain("readName");
  const requests = [...tiers.requests].sort((a, b) => a.loc.start - b.loc.start);
  expect(
    requests.map((r) => [r.code, r.seed, r.scope, r.unit.kind, r.unit.name, r.enclosing.name]),
  ).toEqual([
    ["SC1090", "reflection", "reached", "class", "Point", "<top level>"],
    ["SC2020", "operation", "reached", "function", "precise", "precise"],
  ]);
  expect(tiers.units.map((u) => [u.kind, u.name, u.requests, u.sites])).toEqual([
    ["class", "Point", 1, 0],
    ["function", "<top level>", 0, 1],
    ["function", "precise", 1, 1],
  ]);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.tiers?.requests[0]).toMatchObject({ unit: { kind: expect.any(String) } });
  const relative = JSON.parse(JSON.stringify(tiers).replaceAll(repoRoot + "/", "")) as typeof tiers;
  await expect(renderExplainDynamic(relative)).toMatchFileSnapshot(
    "__snapshots__/coverage-explain-dynamic.txt",
  );
  expect(renderExplainDynamic(relative, { query: "Point" })).toContain("class Point");
  expect(renderExplainDynamic(relative, { query: "Point" })).not.toContain("binding n");
  expect(renderExplainDynamic(relative, { query: "nothing" })).toContain(
    "no demoted unit matches 'nothing'",
  );
});

test("--explain-dynamic explains the runtime-optional storage behind a narrowed read", async () => {
  const { coverage, sourceTexts } = analyze(fixture("runtime-optional-narrowing.ts"), {
    explainDynamic: true,
  });
  const slots = coverage.tiers!.runtimeOptional;
  // Each binding holds a value an unchecked read can leave undefined, while
  // the checker types every read with the declared type; the decision names
  // the read that made the slot optional.
  expect(slots.map((s) => [s.name, s.storage, s.narrowed])).toEqual([
    ["count", "number | undefined", "number"],
    ["label", "string | undefined", "string"],
    ["first", "number | undefined", "number"],
  ]);
  expect(slots.map((s) => s.decisions.map((d) => d.kind))).toEqual([
    ["binding"],
    ["binding"],
    ["pattern-binding"],
  ]);
  // A declared optional parameter leaves no hidden absence to report.
  expect(slots.some((s) => s.name === "value")).toBe(false);
  const guard = slots[0]!;
  // The `typeof` guard and the read it guards; the fixture's type alias
  // references the binding but does not read its storage.
  expect(guard.reads).toHaveLength(2);
  for (const read of guard.reads) expect(read.end).toBeGreaterThan(read.start);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.tiers?.runtimeOptional[0]).toMatchObject({
    name: "count",
    storage: "number | undefined",
    narrowed: "number",
    decisions: [{ kind: "binding" }],
  });
  expect(envelope.tiers?.runtimeOptional[0]?.reads.length).toBe(guard.reads.length);
  const relative = JSON.parse(
    JSON.stringify(coverage.tiers).replaceAll(repoRoot + "/", ""),
  ) as typeof coverage.tiers;
  await expect(renderExplainDynamic(relative!)).toMatchFileSnapshot(
    "__snapshots__/coverage-explain-runtime-optional.txt",
  );
});

test("--explain-dynamic names the short call that passed undefined to a widened parameter", () => {
  const { coverage } = analyze(fixture("runtime-optional-parameter.js"), { explainDynamic: true });
  const slots = coverage.tiers!.runtimeOptional;
  expect(slots.map((s) => [s.name, s.storage, s.narrowed])).toEqual([
    ["value", "number | undefined", "number"],
  ]);
  expect(slots[0]!.decisions).toMatchObject([
    { kind: "parameter", detail: "(omitted or undefined argument)" },
  ]);
});

test("--explain-dynamic reports shorthand reads and multi-arm guard narrowings", () => {
  const { coverage } = analyze(fixture("runtime-optional-shorthand.ts"), { explainDynamic: true });
  const slots = coverage.tiers!.runtimeOptional;
  // A guard that narrows the slot to several storage arms at once is still a
  // read below the storage, and every distinct narrowing it reaches is
  // listed.
  const item = slots.find((s) => s.name === "item");
  expect(item?.storage).toBe("string | number | boolean | undefined");
  expect(item?.narrowed.split(" or ").sort()).toEqual([
    "boolean | number",
    "boolean | number | string",
    "number | string",
  ]);
  // An object shorthand reads the binding behind the property it creates, so
  // a slot whose only read is a shorthand keeps that read.
  const label = slots.find((s) => s.name === "label");
  expect(label?.storage).toBe("string | undefined");
  expect(label?.narrowed).toBe("string");
  expect(label?.reads).toHaveLength(1);
});

test("--explain-dynamic lists the type failures localized failure would turn into dynamic slots", async () => {
  const { coverage } = analyze(fixture("localized-failure.ts"), { explainDynamic: true });
  const report = coverage.tiers!.localizedFailure;
  // Locals, fields and parameters degrade (stages L1 and L2), and the
  // 'any' field compiles; only the refused BigInt64Array field and its
  // construction remain.
  expect(coverage.dynamicSlots?.map((s) => [s.slot, s.name])).toEqual([
    ["field", "tools"],
    ["param", "progress"],
    ["local", "callbacks"],
  ]);
  expect(report.errors).toBe(2);
  expect(report.typeFailures).toEqual({ degradable: 0, refused: 1 });
  expect(report.slots).toEqual([]);
  expect(report.cascades).toBe(1);
  expect(report.remainingByCode).toEqual({ SC1090: 1, SC2020: 1 });
  const relative = JSON.parse(
    JSON.stringify(coverage.tiers).replaceAll(repoRoot + "/", ""),
  ) as typeof coverage.tiers;
  await expect(renderExplainDynamic(relative!)).toMatchFileSnapshot(
    "__snapshots__/coverage-explain-localized-failure.txt",
  );
});

test("a local or module global whose declared type does not compile becomes a dynamic slot", async () => {
  const program = join(repoRoot, "tests/corpus/localized-failure-locals.ts");
  const { coverage, sourceTexts } = analyze(program);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.dynamicSlots?.map((s) => [s.slot, s.name, s.declaredType, s.code])).toEqual([
    ["global", "current", "Callbacks | undefined", "SC2009"],
    ["global", "all", "(number | Callbacks)[]", "SC2009"],
    ["local", "local", "Callbacks | undefined", "SC2009"],
  ]);
  // The loop over `all` is top-level code: its dynamic operations count too.
  expect(coverage.dynamicSlots?.find((s) => s.name === "all")?.operations).toBeGreaterThan(0);
  expect(coverage.performance?.filter((d) => d.code === "SC6104")).toHaveLength(3);
  expect(coveragePasses(coverage, "blockers")).toBe(true);
  expect(coveragePasses(coverage, "dynamic")).toBe(true);
  expect(coveragePasses(coverage, "dynamic-slots")).toBe(false);
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.dynamicSlots?.map((s) => [s.kind, s.name, s.line])).toEqual([
    ["global", "current", 10],
    ["global", "all", 36],
    ["local", "local", 14],
  ]);
  expect(envelope.diagnostics.filter((d) => d.code === "SC6104").map((d) => d.severity)).toEqual([
    "warning",
    "warning",
    "warning",
  ]);
  const text = renderCoverage(coverage, { sourceTexts, root: repoRoot });
  expect(text).toContain("dynamic slots       3");
  expect(text).toContain("module global 'current' (declared 'Callbacks | undefined')");
  // --tier=static-only keeps every refusal.
  const strict = analyze(program, { tier: "static-only" }).coverage;
  expect(strict.dynamicSlots).toBeUndefined();
  expect(strict.diagnostics.map((d) => d.code)).toContain("SC2009");
});

test("dynamic slots rank by their dynamic operations and name themselves in SC6101", () => {
  const { coverage } = analyze(fixture("dynamic-slot-hot.ts"));
  const slots = coverage.dynamicSlots ?? [];
  expect(slots.find((s) => s.name === "plugins")?.partial).toBe(true);
  expect(slots.some((s) => (s.operations ?? 0) > 0)).toBe(true);
  const hot = coverage.performance?.find((d) => d.code === "SC6101");
  expect(hot?.message).toContain("`hook` is a dynamic piece of `Plugin[]` (declared `Hook`");
});

test("a type that is a dynamic piece and a slot of its own counts toward its own slot", () => {
  const { coverage } = analyze(fixture("dynamic-slot-shared.ts"));
  const slots = coverage.dynamicSlots ?? [];
  expect(slots.find((s) => s.name === "current")?.operations).toBeGreaterThan(0);
  expect(slots.find((s) => s.name === "plugins")?.operations ?? 0).toBe(0);
  const hot = coverage.performance?.find((d) => d.code === "SC6101");
  expect(hot?.message).toContain("`current` is a dynamic slot (declared `Hook`");
});

test("dynamic slots of one declared type count their own operations", () => {
  const { coverage } = analyze(fixture("dynamic-slot-same-type.ts"));
  const slots = coverage.dynamicSlots ?? [];
  const hot = slots.find((s) => s.name === "hot")?.operations ?? 0;
  const cold = slots.find((s) => s.name === "cold")?.operations ?? 0;
  expect(hot).toBeGreaterThan(cold);
  const hotWarning = coverage.performance?.find((d) => d.code === "SC6101");
  expect(hotWarning?.message).toContain("`hot` is a dynamic slot (declared `Hook`");
});

test("CLI: --tier and --explain-dynamic", () => {
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-tier-"));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", scriptcCli, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    });
  try {
    const explained = run(
      "coverage",
      fixture("tier-demotions.ts"),
      "--explain-dynamic",
      "--tier=static-only",
    );
    expect(explained.status).toBe(0);
    expect(explained.stdout).toContain("in dynamic tier     1");
    expect(explained.stdout).toContain("--tier=static-only");
    expect(explained.stdout).toContain("function precise");
    const one = run("coverage", fixture("tier-demotions.ts"), "--explain-dynamic=Point");
    expect(one.stdout).toContain("class Point");
    expect(one.stdout).not.toContain("function precise");
    const bad = run("coverage", fixture("tier-demotions.ts"), "--tier=dynamic-only");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('unknown --tier value "dynamic-only"');
    const misplaced = run("build", fixture("tier-demotions.ts"), "--explain-dynamic");
    expect(misplaced.status).toBe(1);
    expect(misplaced.stderr).toContain("--explain-dynamic is a coverage option");
    // Until demotion lands, static-only compiles exactly like the default.
    const ir = (name: string, ...args: string[]) => {
      const out = join(outDir, name);
      const built = run(
        "build",
        join(repoRoot, "tests/corpus/400-fib.ts"),
        "--emit=ir",
        "-o",
        out,
        ...args,
      );
      expect(built.status).toBe(0);
      return readFileSync(out, "utf8");
    };
    expect(ir("static-only.ir.json", "--tier=static-only")).toBe(ir("auto.ir.json"));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("fully static program reports 100%", () => {
  const out = report(join(repoRoot, "tests/corpus/400-fib.ts"));
  expect(out).toContain("(100%)");
  expect(out).toContain("fully static");
});

test("fully static JavaScript program reports 100%", () => {
  const out = report(join(repoRoot, "tests/corpus/1590-js-unannotated.js"));
  expect(out).toContain("(100%)");
  expect(out).toContain("fully static");
});

test.each(["3062-runtime-optional-record-guards.ts", "3063-runtime-optional-class-guards.ts"])(
  "runtime-optional guard receivers stay static: %s",
  (name) => {
    {
      const { coverage } = analyze(join(repoRoot, "tests/corpus", name), {});
      expect(coverage.preflightFailed).toBe(false);
      expect(coverage.diagnostics).toEqual([]);
      expect(coverage.stats.statementsFailed).toBe(0);
    }
  },
);

test("abstract methods without implementations below a receiver stay static", () => {
  // A direct call with no concrete override below the receiver's static
  // class lowers to Node's "<callee> is not a function" TypeError, and an
  // untyped lookup selects the nearest implementation or reads undefined:
  // neither defers (the class dynamic dispatch's per-class branches used to
  // ask an abstract declaration for a method value).
  const { coverage } = analyze(
    join(repoRoot, "tests/corpus/abstract-methods-without-implementations.ts"),
  );
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.unreached?.diagnostics ?? []).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
});

test("coverage preserves function-local class capture environments", () => {
  const { coverage } = analyze(join(repoRoot, "tests/corpus/local-class-unknown.ts"));
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
  expect(coverage.unreached?.diagnostics ?? []).toEqual([]);
});

test("module stream aliases remain static in separately declared functions", () => {
  const { coverage } = analyze(join(repoRoot, "tests/corpus/stdio-write-errors.mjs"));
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.runtimeFences ?? []).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
});

test("runtime-optional refined unions report blockers without crashing", () => {
  {
    const { coverage } = analyze(
      join(repoRoot, "tests/diagnostics/runtime-optional-refined-union.ts"),
      {},
    );
    expect(coverage.preflightFailed).toBe(false);
    expect(coverage.diagnostics.map((d) => d.code)).toEqual(["SC1090"]);
    expect(coverage.stats.statementsFailed).toBe(1);
  }
});

test("an array callback's parameter without a lowering is its statement's to lower or refuse", () => {
  // The analysis that widens callback parameters for missing elements asks
  // for each parameter's type before any body lowers. A type with no
  // lowering is not that analysis' to refuse: the callbacks here compile,
  // each parameter as a dynamic slot, exactly as they do over an array
  // without holes, and the build and the report agree.
  const { coverage } = analyze(
    join(repoRoot, "tests/corpus/9287-array-callback-parameter-without-lowering.ts"),
  );
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
  expect(coverage.unreached?.diagnostics ?? []).toEqual([]);
  const slots = coverage.dynamicSlots ?? [];
  expect(slots.filter((s) => s.slot === "param" && s.name === "e")).toHaveLength(9);
  expect(slots.map((s) => s.name)).toContain("seen");
});

test("the unreached pass asks about an array type the reachable pass degraded, and reports what a build reports", async () => {
  // A row type declared by a linked workspace package has no lowering here,
  // and an array of it in a class field degrades to its canonical form
  // where the reachable pass commits the field. The unreached pass inherits
  // that form, so its callback analysis meets a native array whose element
  // type still has no lowering. That type is the callback statement's to
  // refuse, as the reachable pass already did: the report ends, and its
  // errors are the build's, site by site.
  const program = fixture("workspace-declared-rows/main.ts");
  const { coverage } = analyze(program);
  expect(coverage.preflightFailed).toBe(false);
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-coverage-degraded-array-"));
  try {
    const built = await compile(program, {
      outputKind: "ir",
      outPath: join(outDir, "main.ir.json"),
      outDir,
    });
    // Whatever the build reports, the report says the same, site by site.
    // The types a linked workspace package declares compile now, so this
    // fixture builds and there is nothing to report; while its row type was
    // refused, these were the build's five errors.
    const site = (d: { code: string; loc: { file: string; start: number; end: number } }) =>
      `${d.code} ${d.loc.file.replace(repoRoot + "/", "")}:${d.loc.start}-${d.loc.end}`;
    const reported = built.ok ? [] : built.diagnostics;
    expect(coverage.diagnostics.map(site).sort()).toEqual(reported.map(site).sort());
    expect(built.ok).toBe(true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  expect(coverage.unreached?.diagnostics ?? []).toEqual([]);
});

test("a rejected class reached only through a receiver probe reports its own diagnostic once", () => {
  const program = join(repoRoot, "tests/diagnostics/deferred-class-receiver/main.ts");
  // The class's refusal, as the diagnostics corpus pins it (--tier=static-only).
  const { coverage } = analyze(program, { tier: "static-only" });
  const messages = coverage.diagnostics.map((d) => d.message);
  expect(
    messages.filter((m) => m.startsWith("'MapIterator<string>'-typed class fields")),
  ).toHaveLength(1);
  expect(messages.some((m) => m.startsWith("constructing through a class value"))).toBe(true);
  expect(coverage.unreached?.diagnostics ?? []).toEqual([]);
  // Localized failure retries the class where the probe's statement commits
  // the flush, with the field policy lifted, and it compiles.
  expect(analyze(program).coverage.diagnostics).toEqual([]);
});

test("settled generic rest-order fences count each source statement once", () => {
  const { coverage } = analyze(join(repoRoot, "tests/diagnostics/retained-generic-rest-order.ts"));
  expect(coverage.diagnostics.map((d) => d.code)).toEqual(["SC1031", "SC2004"]);
  expect(coverage.stats.statementsFailed).toBe(2);
});

test("CommonJS table exports of bindings that can change after the export keep their refusal", () => {
  // JavaScript refusals defer to run time: they are the runtime fences.
  // `module.exports = counter` stores the value the binding held at that
  // statement, as Node does, so the whole-export form compiles; a binding
  // copied into a table has no storage of its own, so a later write would
  // be invisible to importers and fences instead.
  const { coverage } = analyze(fixture("cjs-mutable-exports/main.js"));
  const refused = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])]
    .map((d) => /exporting the mutable 'let' binding '(\w+)'/.exec(d.message)?.[1])
    .filter((name) => name !== undefined)
    .sort();
  expect(refused).toEqual(["tab", "twice"]);
});

test("CommonJS namespace reads of exports a re-exported module assigns later read the end-of-evaluation value", () => {
  // wrapper.cjs re-exports impl.cjs, whose set() assigns `current` after
  // evaluation; `version` never changes. Node's namespace keeps impl.cjs's
  // end-of-evaluation values, so the reads compile to the snapshot slots
  // registered for the names a re-exported module assigns later
  // (tests/corpus/cjs-namespace-reexport-later-assignment).
  const { coverage } = analyze(fixture("cjs-namespace-reexports/main.mjs"));
  const refused = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])]
    .map(
      (d) =>
        /reads of '(\w+)' through namespace imports of CommonJS modules whose functions assign exports/.exec(
          d.message,
        )?.[1],
    )
    .filter((name) => name !== undefined);
  expect(refused).toEqual([]);
});

test("inferred JavaScript compiles natively", async () => {
  // The js-gap fixture turns noImplicitAny off. Its inferred parameter
  // uses checked native values alongside the JSDoc-typed neighbor.
  await expect(report(fixture("js-gap/gap.js"))).toMatchFileSnapshot(
    "__snapshots__/coverage-js-gap.txt",
  );
});

test("a JavaScript builtin alias reads the same function value as the call target", async () => {
  await expect(report(fixture("js-builtin-callable-alias.js"))).toMatchFileSnapshot(
    "__snapshots__/coverage-js-builtin-callable-alias.txt",
  );
});

test("types only a package's .d.ts declares stay static through re-exports and .mjs entries", () => {
  // shape-kinds re-exports types its .d.ts entry imports; row-module's
  // runtime entry is an .mjs file. Without their declared types the
  // program's uses of Form, Kind and Row run in the dynamic tier (12
  // statements); with them only the packages' own JavaScript does (3).
  // readRows's result keeps its declared number type, so `count - 1` is
  // native arithmetic too.
  const { coverage } = analyze(
    join(repoRoot, "tests/corpus/7004-package-declared-type-reexports/main.ts"),
  );
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.stats.statementsDynamic).toBe(3);
});

test("any-typed checked-dynamic operators compile natively", () => {
  const file = join(repoRoot, "tests/corpus/2856-dynamic-any-local-operators.ts");
  const staticCoverage = analyze(file).coverage;
  expect(staticCoverage.diagnostics).toEqual([]);
  expect(staticCoverage.stats.statementsFailed).toBe(0);
});

test("npm packages compile by default", async () => {
  // Every site of a package-declared value groups into one SC2013 line
  // naming the package ("values from the 'mathkit' package ..."), inside

  // the two views of the same program stay in sync.
  await expect(
    report(join(repoRoot, "tests/corpus/native-npm-imports/main.ts")),
  ).toMatchFileSnapshot("__snapshots__/coverage-npm-packages.txt");
});

test("import fences no longer stop analysis: percentage plus module blockers", async () => {
  // The fenced module reports ONE grouped blocker (the import line plus
  // every use of its bindings carry the same message); the rest of the
  // program still counts. Lives in the node-types fixture: builtin
  // specifiers only RESOLVE (typecheck) with @types/node adopted — the
  // fallback world turns them into tsc errors, which stay fatal. The same
  // file must FAIL a build (compile() keeps preflight fatal).
  await expect(
    report(join(repoRoot, "tests/fixtures/node-types/import-fences.ts")),
  ).toMatchFileSnapshot("__snapshots__/coverage-import-fences.txt");
});

test("external host declarations unblock application coverage without inventing runtime semantics", () => {
  const root = fixture("external-types");
  const entry = join(root, "main.ts");
  const externalTypes = { "@native-sdk/core": join(root, "native-sdk-core.d.ts") };

  const unmapped = analyze(entry).coverage;
  expect(unmapped.preflightFailed).toBe(true);
  expect(
    unmapped.diagnostics.some((d) => d.code === "SC0001" && d.message.includes("@native-sdk/core")),
  ).toBe(true);

  const { coverage } = analyze(entry, { externalTypes });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.stats.statementsTotal).toBeGreaterThan(0);
  expect(coverage.diagnostics.some((d) => d.code === "SC0001")).toBe(false);
  expect(
    coverage.diagnostics.some(
      (d) =>
        d.code === "SC1010" &&
        d.message.includes("external host module") &&
        d.message.includes("--external-types"),
    ),
  ).toBe(true);
  const out = renderCoverage({
    ...coverage,
    file: "tests/coverage-fixtures/external-types/main.ts",
  });
  expect(out).toContain("statements analyzed");
  expect(out).toContain("@native-sdk/core");
});

test("external declaration barrels leave type-only local code fully analyzable", () => {
  const root = fixture("external-types");
  const { coverage } = analyze(join(root, "type-only.ts"), {
    externalTypes: { "@native-sdk/core": join(root, "native-sdk-core.d.ts") },
  });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
});

test("external host mappings fence dynamic imports", () => {
  const root = fixture("external-types");
  const { coverage } = analyze(join(root, "dynamic.ts"), {
    externalTypes: { "@native-sdk/core": join(root, "native-sdk-core.d.ts") },
  });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.stats.statementsFailed).toBeGreaterThan(0);
  expect(
    coverage.diagnostics.some(
      (d) =>
        d.code === "SC1010" &&
        d.message.includes("@native-sdk/core") &&
        d.message.includes("--external-types"),
    ),
  ).toBe(true);
});

test("external host mappings fence side-effect CommonJS requires", () => {
  const root = fixture("external-types");
  const { coverage } = analyze(join(root, "side-effect.cjs"), {
    externalTypes: { "@native-sdk/core": join(root, "native-sdk-core.d.ts") },
  });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.stats.statementsFailed).toBeGreaterThan(0);
  const blockers = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
  expect(
    blockers.some(
      (d) =>
        d.code === "SC1010" &&
        d.message.includes("@native-sdk/core") &&
        d.message.includes("external host module"),
    ),
  ).toBe(true);
});

test("shared external declarations retain the specifier selected by each local facade", () => {
  const root = fixture("external-types");
  const declaration = join(root, "native-sdk-core.d.ts");
  const { coverage } = analyze(join(root, "facade-consumer.ts"), {
    externalTypes: {
      "@native-sdk/core": declaration,
      "@native-sdk/unused": declaration,
    },
  });
  expect(coverage.preflightFailed).toBe(false);
  const valueBlockers = coverage.diagnostics.filter(
    (d) => d.code === "SC1010" && d.message.startsWith("values from"),
  );
  expect(valueBlockers.some((d) => d.message.includes("@native-sdk/core"))).toBe(true);
  expect(valueBlockers.some((d) => d.message.includes("@native-sdk/unused"))).toBe(true);
});

test("external star facades do not claim local exports", () => {
  const root = fixture("external-types");
  const { coverage } = analyze(join(root, "mixed-star-consumer.ts"), {
    externalTypes: { "@native-sdk/core": join(root, "native-sdk-core.d.ts") },
  });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.stats.statementsTotal).toBe(2);
  expect(coverage.stats.statementsFailed).toBe(0);
  expect(
    coverage.diagnostics.some(
      (d) =>
        d.code === "SC1010" && d.message.includes("the '@native-sdk/core' external host module"),
    ),
  ).toBe(true);
  expect(
    coverage.diagnostics.some((d) => d.code === "SC1010" && d.message.startsWith("values from")),
  ).toBe(false);
});

test("external host mappings take precedence over overlapping npm-static packages", () => {
  const root = fixture("external-types");
  const entry = join(repoRoot, "tests/fixtures/npm-static/slash-cli.ts");
  const { coverage } = analyze(entry, {
    npmStatic: ["slash"],
    externalTypes: { slash: join(root, "slash-host.d.ts") },
  });
  expect(coverage.preflightFailed).toBe(false);
  expect(coverage.npmStatic).toEqual([
    {
      package: "slash",
      status: "refused",
      detail: 'mapped as an external host module by --external-types ("slash")',
    },
  ]);
  expect(coverage.diagnostics.some((d) => d.code === "SC2013")).toBe(false);
  expect(
    coverage.diagnostics.some((d) => d.code === "SC1010" && d.message.includes("'slash'")),
  ).toBe(true);
});

test("CLI accepts repeatable --external-types mappings for coverage", () => {
  const root = fixture("external-types");
  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const out = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      scriptcCli,
      "coverage",
      join(root, "main.ts"),
      "--external-types",
      `@native-sdk/core=${join(root, "native-sdk-core.d.ts")}`,
      "--external-types",
      `@native-sdk/unused=${join(root, "native-sdk-core.d.ts")}`,
    ],
    { cwd: repoRoot, encoding: "utf8" },
  );
  expect(out).toContain("statements analyzed");
  expect(out).toContain("@native-sdk/core");
  expect(out).not.toContain("Cannot find module");
});

test("external type mappings reject TypeScript paths patterns", () => {
  const root = fixture("external-types");
  const entry = join(root, "type-only.ts");
  const declaration = join(root, "native-sdk-core.d.ts");
  expect(() => analyze(entry, { externalTypes: { "@native-sdk/*": declaration } })).toThrow(
    "expected an exact bare package specifier",
  );

  const scriptcCli = join(repoRoot, "packages/cli/src/main.ts");
  const cli = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      scriptcCli,
      "coverage",
      entry,
      "--external-types",
      `@native-sdk/*=${declaration}`,
    ],
    { cwd: repoRoot, encoding: "utf8" },
  );
  expect(cli.status).toBe(1);
  expect(cli.stderr).toContain("expected an exact bare package specifier");
});

test("external type mappings reject non-declaration and unreadable API paths", () => {
  const root = fixture("external-types");
  const entry = join(root, "type-only.ts");
  expect(() =>
    analyze(entry, { externalTypes: { "@native-sdk/core": join(root, "main.ts") } }),
  ).toThrow("expected a .d.ts, .d.mts, or .d.cts file");
  expect(() =>
    analyze(entry, { externalTypes: { "@native-sdk/core": join(root, "missing.d.ts") } }),
  ).toThrow("does not name a readable file");
});

test("type errors block analysis", () => {
  const out = report(fixture("type-errors.ts"));
  expect(out).toContain("not analyzable");
  expect(out).toContain("1 TypeScript error");
});

test("type errors render the same code frame a build prints", () => {
  const { coverage, sourceTexts } = analyze(fixture("type-errors.ts"));
  const out = renderCoverage(coverage, { sourceTexts });
  expect(out).toContain("not analyzable");
  expect(out).toContain("error SC0001");
  // The frame gutter with the offending line, exactly the build renderer.
  expect(out).toMatch(/\d+ \| /);
  expect(out).toContain("^");
});

test("bare '.' and '..' imports are relative edges (the vercel-CLI dialect)", () => {
  // `from '..'` / `from '.'` resolve as directory imports to the target's
  // index module — exactly what the project's bundler-resolution checker
  // answered — so the graph loads and everything compiles statically.
  const out = report(fixture("dot-parent/main.ts"));
  expect(out).toContain("(100%)");
  expect(out).toContain("fully static");
});

test("a cycle whose top level calls a builtin with a builtin function value is admitted", () => {
  // vercel's link.ts cluster: `promisify(fs.readFile)` at a cycle member's
  // top level. Callee and callable argument are both dts-rooted — no user
  // code can run in the init window — so no SC1016 and the analysis
  // renders statement counts (the statement itself may stay a
  // statement-LEVEL blocker; that is a different fence).
  const out = report(fixture("cycle-inert-builtin/main.ts"));
  expect(out).not.toContain("circular imports");
  expect(out).toContain("statements analyzed");
});

test("Node islands (report-only): one package per class, gap islands first", async () => {
  // ni-gap (a fence inside the native subset), ni-eval (new Function),
  // ni-ctor (a class prototype grown at run time, carrying ni-dep),
  // ni-bundled (not compilable as shipped), ni-typed (native, also reached
  // from ni-ctor).
  const entry = fixture("node-islands/main.ts");
  await expect(report(entry)).toMatchFileSnapshot("__snapshots__/coverage-node-islands.txt");
  const { coverage, sourceTexts } = analyze(entry);
  const islands = coverage.nodeIslands!;
  // ni-gap compiles statically on this branch (its builtin-alias escape runs
  // like Node); a package whose code generates code from strings still
  // diverges (SC6010: it throws where Node compiles), so ni-eval stays a
  // would-be runtime island even though the build does not refuse it.
  expect(islands.islands.map((i) => [i.package, i.class])).toEqual([
    ["ni-eval", "runtime"],
    ["ni-ctor", "object-model"],
    ["ni-bundled", "packaging"],
  ]);
  // ni-gap compiles like Node now, so it is a native package of the program
  // with no island of its own.
  expect(islands.packages.map((p) => [p.package, p.status, p.islands])).toEqual([
    ["ni-dep", "inside", ["ni-ctor"]],
    ["ni-gap", "native", []],
    ["ni-typed", "shared", ["ni-ctor"]],
  ]);
  await expect(
    renderExplainIsland(coverage.nodeIslands, "ni-ctor", { sourceTexts, root: repoRoot }),
  ).toMatchFileSnapshot("__snapshots__/coverage-node-islands-explain.txt");
  expect(renderExplainIsland(coverage.nodeIslands, "ni-dep", { root: repoRoot })).toContain(
    "only ni-ctor imports it",
  );
  // The machine-readable form carries the same decisions.
  const envelope = coverageEnvelope(coverage, { compilerVersion: "test", sourceTexts });
  expect(envelope.nodeIslands?.mode).toBe("would-be");
  expect(envelope.nodeIslands?.islands.map((i) => [i.package, i.class, i.at?.line])).toEqual([
    ["ni-eval", "runtime", 4],
    ["ni-ctor", "object-model", 26],
    ["ni-bundled", "packaging", undefined],
  ]);
  // The gates: the blocker gate is today's build (which refuses
  // ni-bundled with SC2013, and nothing else); the island gates fail on
  // the would-be islands.
  expect(coverage.diagnostics.every((d) => d.code === "SC2013")).toBe(true);
  // No package is a gap island on this branch: the builtin-alias escape
  // compiles and runs like Node, so the gap gate passes; the would-be
  // runtime island (ni-eval) still fails the islands gate.
  expect(coveragePasses(coverage, "island-gaps")).toBe(true);
  expect(coveragePasses(coverage, "node-islands")).toBe(false);
});

test("a package the policy islands types its values as island handles", async () => {
  // The analysis lowers with the island set a build would decide, so an SDK
  // whose implementation is not compiled natively (ni-config ships a webpack
  // marker) types its config object as an island handle. Writing a member
  // (`config.region = …`, what a client-config builder does) is then a
  // dynamic property write the build lowers through the island, not
  // "assignment to non-variables" (SC1090) on an unmapped package type.
  const entry = fixture("node-islands-config-writes/main.ts");
  await expect(report(entry)).toMatchFileSnapshot(
    "__snapshots__/coverage-node-islands-config-writes.txt",
  );
  const { coverage } = analyze(entry);
  expect(coverage.stats.statementsFailed).toBe(0);
  expect(coverage.diagnostics.filter((d) => d.code !== "SC2013")).toEqual([]);
  expect(coverage.nodeIslands?.islands.map((i) => [i.package, i.class])).toEqual([
    ["ni-config", "packaging"],
  ]);
});

test("an untyped island value stored where its origin is no longer followed is reported", async () => {
  // An assertion applied to a value the compiler sees comes out of an island
  // (directly, through a const, a parameter or a return of the program's
  // functions) is a view of the island's object. Stored in an element, a
  // container, a reassigned binding, a member, a literal the program keeps,
  // a class field or a generic helper, the value is read back with no origin,
  // and an assertion applied to it then copies: SC6007 names each store.
  const entry = fixture("node-islands-untracked-store/main.ts");
  await expect(report(entry)).toMatchFileSnapshot(
    "__snapshots__/coverage-node-islands-untracked-store.txt",
  );
  const { coverage } = analyze(entry);
  expect(coverage.diagnostics.filter((d) => d.code !== "SC2013")).toEqual([]);
  const stores = (coverage.divergences ?? []).filter((d) => d.code === "SC6007");
  // One per store: the element, the Map value, the `let` and its
  // reassignment, the member, the two kept literals, the class field and
  // the generic helper. The snapshot names each line.
  expect(stores.length).toBe(9);
  expect((coverage.divergences ?? []).length).toBe(9);
});

test("a package a build islands by its module-init fence is the same island here", async () => {
  // ni-sdk constructs a Promise subclass at module initialization, as the
  // provider SDKs ship it, so a build runs the package in a Node island
  // (executable/prepare.ts's growth rules). Its declarations then type the
  // program's request objects as island handles, and the writes, pushes and
  // reads in main.ts are dynamic operations on them. The analysis grows the
  // same set from the same pass, so it reports the island and none of those
  // uses as refusals — a build makes none of them.
  const entry = fixture("node-islands-fenced-sdk-values/main.ts");
  await expect(report(entry)).toMatchFileSnapshot(
    "__snapshots__/coverage-node-islands-fenced-sdk-values.txt",
  );
  const { coverage } = analyze(entry);
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
  expect(coverage.nodeIslands?.islands.map((i) => [i.package, i.class])).toEqual([
    ["ni-sdk", "gap"],
  ]);
  // The build decides the same island: its SC8001 note names the package the
  // report lists.
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-island-fenced-sdk-"));
  try {
    const built = await compile(entry, {
      outputKind: "ir",
      outPath: join(outDir, "main.ir.json"),
      outDir,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const islands = (built.warnings ?? []).filter((d) => d.code === "SC8001");
    expect(islands.map((d) => d.message)).toEqual([expect.stringContaining("ni-sdk")]);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("the island reload keeps the define values the analysis started with", () => {
  // ni-sdk fences at module initialization, so lowering grows it into the
  // island set and the analysis reloads the program to lower it as a build
  // does. The reload carries the --define values along: the untaken branch
  // is resolved away in what the report counts, exactly as in the build.
  const entry = fixture("node-islands-fenced-sdk-values/define.js");
  const define = { "process.env.SCRIPTC_COVERAGE_DEFINE": "on" };
  const withDefine = analyze(entry, { define });
  const plain = analyze(entry).coverage;
  expect(withDefine.coverage.nodeIslands?.islands.map((i) => [i.package, i.class])).toEqual([
    ["ni-sdk", "gap"],
  ]);
  const text = [...withDefine.sourceTexts].find(([file]) => file.endsWith("define.js"))?.[1];
  expect(text).not.toContain("untaken");
  expect(withDefine.coverage.stats.statementsTotal).toBeLessThan(plain.stats.statementsTotal);
  expect(withDefine.coverage.stats.statementsFailed).toBe(0);
  expect(withDefine.coverage.diagnostics).toEqual([]);
});

test("unknown scriptc settings warn in a build and make the island report unavailable", async () => {
  const entry = fixture("node-islands-config/main.ts");
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-island-config-"));
  try {
    const built = await compile(entry, {
      outputKind: "ir",
      outPath: join(outDir, "main.ir.json"),
      outDir,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect((built.warnings ?? []).map((d) => [d.code, d.message])).toEqual([
      ["SC8004", `package.json 'scriptc.packages.encoding' has the unknown value "unloded"`],
      ["SC8004", `package.json 'scriptc.packages.debug.run' has the unknown value "island"`],
      ["SC8004", `package.json 'scriptc.nodeIslands.auto' must be true or false, not "yes"`],
      ["SC8004", "package.json 'scriptc.nodeIslands.mode' is not a known Node island setting"],
    ]);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  const { coverage } = analyze(entry);
  expect(coverage.nodeIslands).toBeUndefined();
  expect(renderCoverage({ ...coverage, file: "main.ts" }, { root: repoRoot })).toContain(
    "not analyzable: the project's scriptc configuration has 4 unknown settings",
  );
});

test("Node island policy from the command line: native, forced, off", () => {
  const entry = fixture("node-islands/main.ts");
  const forcedCoverage = analyze(entry, {
    nodeIslands: { native: ["ni-eval"], islands: ["ni-typed", "not-a-dependency"] },
  }).coverage;
  const forced = forcedCoverage.nodeIslands!;
  // A forced package's implementation is not part of the program a build
  // compiles: its class is the CLI mark, and its own module body contributes
  // no coverage failures, exactly as a build's SC8001 note reports it.
  expect(forced.islands.map((i) => [i.package, i.class, i.decision])).toEqual([
    ["ni-ctor", "object-model", "auto"],
    ["ni-bundled", "packaging", "auto"],
    ["ni-typed", "marked", "cli"],
  ]);
  // ni-typed compiles statically but its module body is not part of the
  // lowered program (the CommonJS `exports` assignment its JavaScript
  // carries would report SC1090); a build excludes it, and the analysis
  // reports nothing of it.
  expect(
    [...forcedCoverage.diagnostics, ...(forcedCoverage.runtimeFences ?? [])].filter((d) =>
      d.loc.file.includes("ni-typed"),
    ),
  ).toEqual([]);
  // ni-eval's only reason is code generated from strings, which compiles
  // natively and throws where Node compiles it (SC6010): a native mark builds
  // it rather than failing it as outside the native subset.
  expect(forced.violations).toEqual([]);
  expect(forced.unknownPackages).toEqual(["not-a-dependency"]);
  const off = analyze(entry, { nodeIslands: { mode: "off" } }).coverage;
  expect(off.nodeIslands!.islands).toEqual([]);
  // ni-eval (code from strings) compiles natively, so the two packages that
  // cannot are the violations; the comment on the line above names them.
  expect(off.nodeIslands!.violations.map((v) => v.code)).toEqual(["SC8002", "SC8002"]);
  expect(coveragePasses(off, "island-gaps")).toBe(false);
});

test("--strict-user-js reports R2 constructs in user JavaScript as SC8101–SC8105", async () => {
  const entry = fixture("node-islands-user-js.cjs");
  // Without the flag the user module is not part of any island report.
  expect(analyze(entry).coverage.nodeIslands).toBeUndefined();
  const { coverage } = analyze(entry, { nodeIslands: { strictUserJs: true } });
  expect(coverage.diagnostics.map((d) => d.code).filter((c) => c.startsWith("SC81"))).toEqual([
    "SC8103",
    "SC8101",
    "SC8102",
    "SC8104",
    "SC8105",
  ]);
  await expect(
    renderCoverage(
      { ...coverage, file: coverage.file.replace(repoRoot + "/", "") },
      { root: repoRoot },
    ),
  ).toMatchFileSnapshot("__snapshots__/coverage-node-islands-user-js.txt");
});

test("island packages: package data types and callable handles cross the boundary", () => {
  // The types-only twin of an island package declares shapes the type
  // mapper must read as data the program receives, never as a value the
  // package's implementation produces: a union alias over Node data types
  // (`Buffer | ArrayBuffer | Buffer[]`, `@types/ws`'s RawData) becomes the
  // checked dynamic value, and a callable type with no native
  // representation (`express.json()`'s NextHandleFunction) stays the handle
  // of the function the island made.
  for (const [name, pkg] of [
    ["island-package-type-alias", "frames"],
    ["island-callable-handle", "bodyish"],
  ] as const) {
    const { coverage } = analyze(join(repoRoot, "tests/corpus", name, "main.ts"));
    expect(coverage.diagnostics, name).toEqual([]);
    expect(
      coverage.nodeIslands?.islands.map((i) => i.package),
      name,
    ).toContain(pkg);
  }
});

test("Object.assign with a non-literal source leaves an unrelated class static", () => {
  // The source is not an object literal, so the write installs keys it
  // cannot name; the target's type admits no class instance, so no method
  // of the program's classes can be replaced and none becomes dynamic.
  const { coverage } = analyze(fixture("wildcard-assign/main.ts"), { explainDynamic: true });
  const names = coverage.tiers!.dynamicFunctions.map((fn) => fn.name);
  expect(names.filter((name) => name.includes("Counter"))).toEqual([]);
  expect(coverage.stats.statementsFailed).toBe(0);
});

test("an npm package's wildcard writes do not mark the application's classes", () => {
  // A package's own computed-key writes reach the values the package holds;
  // they name the package's classes, never the application's.
  const { coverage } = analyze(fixture("wildcard-package/main.ts"), { explainDynamic: true });
  const names = coverage.tiers!.dynamicFunctions.map((fn) => fn.name);
  expect(names.filter((name) => name.includes("Queue"))).toEqual([]);
});

test("a typed AbortSignal's fixed members compile statically under --strict", () => {
  // The handle stays checked-dynamic (identity and listener state are the
  // runtime's), but aborted, the inherited EventTarget methods,
  // throwIfAborted and AbortController's signal/abort lower to typed native
  // calls. No function in the fixture may enter the dynamic tier.
  const { coverage } = analyze(fixture("abort-signal-static.ts"), { strict: true });
  expect(coverage.diagnostics).toEqual([]);
  expect(coverage.strictDynamic).toBeUndefined();
});
