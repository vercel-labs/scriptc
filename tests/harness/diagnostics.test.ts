/* Diagnostics quality is a tested artifact: every tests/diagnostics/*.ts
 * program (and JS entries — CommonJS fence diagnostics live on .js files, and
 * a TypeScript source Node runs as CommonJS on a .cts one) must FAIL to
 * compile, and the full rendered output (codes, spans, code frames, hints) is
 * snapshotted.
 */
import { globSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { compile, renderDiagnostics } from "@scriptc/compiler";
import { programDefines } from "./define-directive.js";
import { skipUnownedCanaryTest, suiteCosts } from "./shard.js";

// This file splits its cases only when the canary runner shards it;
// every other lane runs it whole (tests/harness/shard.ts).
const testCosts = suiteCosts(import.meta.filename);
beforeEach((context) => skipUnownedCanaryTest(context, testCosts));

const repoRoot = join(import.meta.dirname, "../..");
const diagDir = join(repoRoot, "tests/diagnostics");
const files = ["ts", "cts", "js", "mjs", "cjs"]
  .flatMap((ext) => [
    ...globSync(join(diagDir, `*.${ext}`)),
    ...globSync(join(diagDir, `*/main.${ext}`)),
  ])
  .sort();

describe(`diagnostics corpus (${files.length} programs)`, () => {
  test.for(files.map((f) => [f.slice(diagDir.length + 1), f] as const))(
    "%s",
    async ([name, file]) => {
      // Flavor-split scratch: some entries reach the backend and emit
      // artifacts (.ll etc.) before failing, and the other flavor's
      // concurrent suite writes the same names — never share the dir.
      // Flavor- and shard-split scratch: other processes of this suite run
      // their own diagnostic programs concurrently, and every one writes the
      // same output name.
      const outDir = join(
        tmpdir(),
        `scriptc-diag-${process.env["SCRIPTC_SAN"] === "1" ? "san" : "plain"}-${
          process.env["SCRIPTC_CANARY_SHARD"]?.replace("/", "-") ?? "all"
        }`,
      );
      // Deliberately NO backend pin: every program here must fail before
      // any backend runs (that is the suite's contract), so the default
      // lane is irrelevant by construction — and riding it proves the
      // fallback machinery never turns a diagnostic into a build.
      // A checker-panic program exercises tsgo's own failures, so it compiles
      // with tsgo.
      const checker = process.env["SCRIPTC_CHECKER"];
      if (name.startsWith("checker-panic-")) process.env["SCRIPTC_CHECKER"] = "tsgo";
      let result: Awaited<ReturnType<typeof compile>>;
      try {
        // --tier=static-only: these programs pin today's refusals, which
        // localized failure otherwise turns into checked dynamic slots
        // (the snapshots double as its proof that static-only keeps them).
        // `// @define` lines in the first two lines build the program with
        // those values, as the corpus does (define-directive.ts).
        const defines = programDefines(readFileSync(file, "utf8").split("\n", 2));
        result = await compile(file, {
          outPath: join(outDir, "never"),
          outDir,
          tier: "static-only",
          ...(defines ? { define: defines.define } : {}),
        });
      } finally {
        if (checker === undefined) delete process.env["SCRIPTC_CHECKER"];
        else process.env["SCRIPTC_CHECKER"] = checker;
      }
      if (result.ok) {
        expect.unreachable(`${name} compiled successfully but must produce diagnostics`);
      }
      const rendered = renderDiagnostics(result.diagnostics, result.sourceTexts, { color: false })
        // keep snapshots machine-independent
        .replaceAll(diagDir + "/", "");
      await expect(rendered).toMatchFileSnapshot(`__snapshots__/${name}.txt`);
    },
  );
});
