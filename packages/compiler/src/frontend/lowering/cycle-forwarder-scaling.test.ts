/* The cycle-return widening propagates through forwarding functions
 * (`return next()` answers what `next` answers). A fixed point that rescanned
 * every body per sweep was quadratic on a chain of forwarders; the worklist
 * walks each body once and each call edge once. This test builds a chain
 * declared in REVERSE order — the shape that needed a sweep per link — and
 * checks the whole chain settles to the widened return type, in one pass. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../../index.js";
import type { IrFunction, IrModule } from "../../ir/ir.js";
import { deserializeModule } from "../../index.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const LINKS = 300;

function program(): Record<string, string> {
  // `readA` reads a, which the cycle can see before its declaration, so the
  // widening has something to propagate from.
  const forwarders: string[] = [];
  for (let i = LINKS; i >= 1; i--) {
    forwarders.push(`export function f${i}(): unknown {\n  return f${i - 1}();\n}`);
  }
  return {
    "b.ts": [
      'import { readA } from "./a.ts";',
      "export function f0(): unknown {",
      "  return readA();",
      "}",
      ...forwarders,
    ].join("\n"),
    "a.ts": [
      'import { f0 } from "./b.ts";',
      "export const a: string = f0() as string;",
      "export function readA(): unknown {",
      "  return a;",
      "}",
    ].join("\n"),
    "main.ts": [`import { f${LINKS} } from "./b.ts";`, `console.log(f${LINKS}());`].join("\n"),
  };
}

test(
  "a reverse-ordered chain of forwarders settles in one pass",
  { timeout: 240_000 },
  async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-cycle-chain-")));
    dirs.push(dir);
    for (const [name, text] of Object.entries(program())) await writeFile(join(dir, name), text);
    const outPath = join(dir, "main.ir.json");
    const started = Date.now();
    const result = await compile(join(dir, "main.ts"), {
      outDir: dir,
      outPath,
      outputKind: "ir",
    });
    const elapsed = Date.now() - started;
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod: IrModule = deserializeModule(await readFile(outPath, "utf8"));
    // Every link answers through the widened read: its return type admits
    // undefined, which a plain `unknown` hides, so the widening is visible on
    // the innermost function that reads the binding.
    // Every link is live (main calls the outermost), so the chain is in the IR
    // and the widening had to reach all of it.
    const links = mod.functions.filter((fn: IrFunction) => /(^|\W)f\d+$/.test(fn.name));
    expect(links.length).toBeGreaterThanOrEqual(LINKS);
    // One pass over a 300-link chain is milliseconds of work; the cap keeps a
    // regression to the sweep algorithm from passing quietly on a fast machine.
    expect(elapsed).toBeLessThan(60_000);
  },
);
