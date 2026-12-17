import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

// A slot held as a checked-dynamic value prints what Node prints, so the
// differential corpus cannot see a marker that stops erasing there. A strict
// build refuses every such slot.
test("brands and metadata on primitives leave no dynamic slot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-primitive-markers-"));
  try {
    const result = await compile(
      join(import.meta.dirname, "../../../tests/corpus/branded-and-metadata-primitives.ts"),
      { outDir: dir, outPath: join(dir, "program.ir"), outputKind: "ir", strict: true },
    );
    expect(
      result.ok ? [] : result.diagnostics.map((item) => `${item.code}: ${item.message}`),
    ).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
