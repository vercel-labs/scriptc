/* The fs descriptor pre-dispatch lowers a JavaScript source's readFileSync,
 * writeFileSync or appendFileSync path argument to decide at run time
 * whether the value is a file descriptor or a path. A UTF-8 read declines
 * that dispatch after the probe has lowered the argument: its path arm
 * answers a string, which only the path form can produce. The form that took
 * the call then lowered the same argument again, so a tree of nested reads
 * with a numeric coercion at each level cost two lowerings per level, and
 * the locals every declined probe declared stayed in the module.
 *
 * The staging local a probe declares is what a lowering leaves behind on
 * decline, so the module's locals count the probes and the lowerings behind
 * them. Nested reads of twice the depth used to cost far more than twice the
 * locals; the kept operand hands the fallback the lowering the probe already
 * made, so both grow with the depth. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

/** A CommonJS program whose read takes `depth` nested numeric-coerced
 * descriptors with a UTF-8 encoding: `fs.readFileSync(Number(<read>), "utf8")`
 * at every level, the innermost read of all taking the file's path. */
function nestedReads(depth: number): string {
  let expression = 'fs.readFileSync("f.txt", "utf8")';
  for (let i = 0; i < depth; i++) expression = `fs.readFileSync(Number(${expression}), "utf8")`;
  return `const fs = require("node:fs");\nlet out = ${expression};\nconsole.log(out.length);\n`;
}

interface Lowered {
  /** Every local the module's functions declare. */
  readonly locals: number;
  /** Every IR node the module's function bodies hold. */
  readonly nodes: number;
}

async function lowered(dir: string, depth: number): Promise<Lowered> {
  const entry = join(dir, `depth-${depth}.cjs`);
  writeFileSync(entry, nestedReads(depth));
  const result = await compile(entry, {
    outputKind: "ir",
    outDir: dir,
    outPath: join(dir, `depth-${depth}.json`),
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const ir = JSON.parse(readFileSync(result.artifact.path, "utf8")) as {
    functions: { locals?: readonly unknown[]; body?: unknown }[];
  };
  let locals = 0;
  let nodes = 0;
  const count = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) count(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    if (typeof (value as { kind?: unknown }).kind === "string") nodes++;
    for (const item of Object.values(value)) count(item);
  };
  for (const fn of ir.functions) {
    locals += (fn.locals ?? []).length;
    count(fn.body);
  }
  return { locals, nodes };
}

test("a declined descriptor probe hands the fallback its lowering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-fs-descriptor-"));
  try {
    const small = await lowered(dir, 6);
    const large = await lowered(dir, 16);
    // A few locals per level: the probe's staging local and the read it
    // stages, never the subtree's copy of them a second time.
    expect(large.locals).toBeLessThan(4 * (16 + 1));
    // Sixteen levels cost well under three times six levels' locals; a
    // repeated subtree would double the count at every level.
    expect(large.locals).toBeLessThan(3 * small.locals + 6);
    expect(large.nodes).toBeLessThan(3 * small.nodes + 16);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
