import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";
import { lastContractFlowVisits } from "../src/contracts/check.js";

/* The reaching-write walk is linear in the statements it visits. Deeply
 * nested do/while (and while/for) loops before a NoThrow call must not
 * re-evaluate each body per nesting level; the visit bound would be
 * astronomically smaller than the exponential 2^depth. */

function nestedProgram(depth: number): string {
  let body = "alias = value;\n";
  for (let level = 0; level < depth; level++) {
    const inner = body;
    if (level < 20) body = `do {\n${inner}} while (false);\n`;
    else if (level % 2 === 0) body = `while (flag) {\n${inner}break;\n}\n`;
    else body = `for (; flag; flag = false) {\n${inner}}\n`;
  }
  return `import type { NoThrow } from "@scriptc/types";
function widthOf(text: string): NoThrow<number> {
  return text.length;
}
function measure(value: string, flag: boolean): number {
  let alias = "fallback";
  ${body}
  return widthOf(alias);
}
const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!, true));
`;
}

test("the NoThrow origin walk visits each statement once through nested loops", async () => {
  const repoRoot = join(import.meta.dirname, "../../..");
  const cacheRoot = join(repoRoot, "node_modules/.cache");
  mkdirSync(cacheRoot, { recursive: true });
  const dir = mkdtempSync(join(cacheRoot, "scriptc-origin-flow-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, nestedProgram(24));
    const result = await compile(entry, {
      outputKind: "ir",
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
    });
    expect(result.diagnostics.some((d) => d.code === "SC7001")).toBe(true);
    // A linear walk over this source is a few hundred statements; the
    // exponential one would be over 2^24.
    expect(lastContractFlowVisits()).toBeLessThan(2000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
