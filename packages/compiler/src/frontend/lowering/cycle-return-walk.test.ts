/* The cycle-return widening walks a returned expression for the calls it
 * makes, through a nested function only when the expression calls it at once:
 * that function's body runs at the return, so its answer can forward. Its own
 * answer is memoized per function, so N nested immediately-invoked functions
 * are walked once each; walking every level's subtree made the work Θ(N²).
 * The walk reports its node count, so the test reads that instead of timing. */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../../index.js";
import { takeCycleReturnWalk } from "./cycle-initialization.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** A two-module cycle whose reader returns nested immediately-invoked
 * functions that end in the widened `var`: the walk must reach it. */
async function walkCount(depth: number): Promise<number> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-cycle-walk-")));
  dirs.push(dir);
  const nested = `${"(() => ".repeat(depth)}value${")()".repeat(depth)}`;
  await writeFile(
    join(dir, "main.ts"),
    `import { read } from "./b.ts";

export var value = 1;

export function touch(): number {
  return read();
}

console.log(touch());
`,
  );
  await writeFile(
    join(dir, "b.ts"),
    `import { value } from "./main.ts";

export function read(): number {
  return ${nested};
}
`,
  );
  takeCycleReturnWalk();
  const result = await compile(join(dir, "main.ts"), {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  return takeCycleReturnWalk();
}

test("nested immediately-invoked returns are walked once per function", async () => {
  const depth = 60;
  const walked = await walkCount(depth);
  // One node per level plus the handful of nodes the cycle's own functions
  // hold; a walk per nesting level would spend about depth²/2.
  expect(walked).toBeLessThan(depth * 10);
});
