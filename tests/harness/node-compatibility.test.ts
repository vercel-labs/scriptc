import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseLedger } from "../../internal/compatibility/src/ledger-format.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const snapshot = parseLedger(
  readFileSync(join(repoRoot, "internal/compatibility/generated/node-v24-internal.json"), "utf8"),
) as {
  rows: Array<{
    chapter: string;
    apiSymbol: string;
    label?: string;
    static?: { evidence?: string; status?: string; tests?: string[] };
  }>;
};

/** Evidence that attributes a row to the fs/promises lowering. The generator
 * prefers a static-support feature row (`compiler-feature:<chapter>.<api>`,
 * from static-support/features/fs.json) over the surface manifest; #4652
 * added feature rows for the fsPromises forms it implemented, so an
 * fsPromises row now carries `compiler-feature:fs.fsPromises.<member>`
 * while the manifest-proxied rows keep the older
 * `surface-manifest:node-builtin.fs.promises.<member>`. */
const FS_PROMISES_EVIDENCE =
  /^(?:surface-manifest:node-builtin\.fs\.promises\.|compiler-feature:fs\.fsPromises\.)/;

describe("Node compatibility generator", () => {
  test("does not attribute bare fs APIs to fs/promises lowering", () => {
    const bareFsRows = snapshot.rows.filter(
      (row) => row.chapter === "fs" && row.apiSymbol.startsWith("fs."),
    );

    expect(bareFsRows.length).toBeGreaterThan(0);
    expect(bareFsRows.every((row) => !FS_PROMISES_EVIDENCE.test(row.static?.evidence ?? ""))).toBe(
      true,
    );
  });

  test("keeps fsPromises APIs attributed to fs/promises lowering", () => {
    const promiseRows = snapshot.rows.filter(
      (row) => row.chapter === "fs" && row.apiSymbol.startsWith("fsPromises."),
    );

    expect(promiseRows.length).toBeGreaterThan(0);
    expect(promiseRows.some((row) => FS_PROMISES_EVIDENCE.test(row.static?.evidence ?? ""))).toBe(
      true,
    );
  });

  test("island-served rows name their differential island evidence", () => {
    const islandRows = snapshot.rows.filter((row) => row.static?.status === "island-served");

    expect(islandRows.length).toBeGreaterThan(0);
    for (const row of islandRows) {
      expect(row.static?.tests?.length ?? 0).toBeGreaterThan(0);
      expect(row.static?.evidence).toMatch(/^compiler-(?:feature|dedicated):/);
    }
    // process.report is answered by the Node island; the native build keeps
    // the refusal, so it is never a native support claim.
    const reportRows = islandRows.filter(
      (row) => row.chapter === "process" && row.label === "report",
    );
    expect(reportRows).toHaveLength(1);
    expect(reportRows[0]?.static?.tests).toContain(
      "tests/corpus/8830-process-report-island/main.ts",
    );
  });
});
