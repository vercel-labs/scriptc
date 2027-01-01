import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("scalar-only string concat locals avoid allocation and match Node across all UTF-16 and index edge cases under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-scalar-string-concats-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "function scanLoop(n: number): number {",
        "  let acc = 0;",
        "  for (let i = 0; i < n; i++) {",
        "    const ch = String.fromCharCode(65 + (i % 26));",
        "    const lit = ch + 'lit';",
        "    acc += lit.charCodeAt(0) + lit.charCodeAt(1) + lit.length;",
        "  }",
        "  return acc;",
        "}",
        "function probeSeam(a: string, b: string, idx: number): string {",
        "  const c = a + b;",
        "  return c.length + ':' + c.charCodeAt(idx);",
        "}",
        "let sideCalls = 0;",
        "function nextIdx(v: number): number {",
        "  sideCalls += 1;",
        "  return v;",
        "}",
        "function singleEvalAndSnapshot(): string {",
        "  let left = 'hi';",
        "  const c = left + 'world';",
        "  left += '!!';",
        "  const u = c.charCodeAt(nextIdx(2));",
        "  return c.length + ':' + u + ':' + sideCalls + ':' + left;",
        "}",
        "function escapingConcat(a: string, b: string): string {",
        "  const c = a + b;",
        "  return c + ':' + c.length;",
        "}",
        "function speculativeBailoutLoop(n: number): number {",
        "  let sum = 2147483600;",
        "  let total = 0;",
        "  for (let i = 0; i < n; i++) {",
        "    const ch = String.fromCharCode(65 + (i % 26));",
        "    const lit = ch + 'bail';",
        "    sum = sum + 20;",
        "    total += lit.charCodeAt(0) + lit.charCodeAt(1) + lit.length + (sum % 17);",
        "  }",
        "  return total;",
        "}",
        "console.log([",
        "  scanLoop(10),",
        "  probeSeam('ab', 'cde', 0),",
        "  probeSeam('ab', 'cde', 1),",
        "  probeSeam('ab', 'cde', 2),",
        "  probeSeam('ab', 'cde', 4),",
        "  probeSeam('ab', 'cde', 5),",
        "  probeSeam('ab', 'cde', -1),",
        "  probeSeam('ab', 'cde', -0.9),",
        "  probeSeam('ab', 'cde', NaN),",
        "  probeSeam('ab', 'cde', 1.9),",
        "  probeSeam('ab', 'cde', Infinity),",
        "  probeSeam('ab', 'cde', -Infinity),",
        "  probeSeam('', 'xyz', 0),",
        "  probeSeam('', 'xyz', NaN),",
        "  probeSeam('', 'xyz', -0.9),",
        "  probeSeam('xyz', '', 2),",
        "  probeSeam('', '', 0),",
        "  probeSeam('a😀', '🚀b', 1),",
        "  probeSeam('a😀', '🚀b', 2),",
        "  probeSeam('a😀', '🚀b', 3),",
        "  probeSeam('a😀', '🚀b', 5),",
        "  probeSeam('\\uD83D', '\\uDE00', 0),",
        "  probeSeam('\\uD83D', '\\uDE00', 1),",
        "  singleEvalAndSnapshot(),",
        "  escapingConcat('foo', 'bar'),",
        "  speculativeBailoutLoop(8),",
        "].join(' | '));",
      ].join("\n"),
    );

    const nodeOut = execFileSync(process.execPath, [src], { encoding: "utf8" });

    const outPath = join(dir, "app");
    const rel = await compile(src, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(outPath, { encoding: "utf8" })).toBe(nodeOut);

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const scanIr = /^define .*@sc_b?f_scanLoop(?:\.i32)?\([^]*?^}/gm;
    const bodies = [...llvm.matchAll(scanIr)].map((m) => m[0]).join("\n");
    expect(bodies).not.toContain("@scr_str_concat(");
    expect(bodies).not.toContain("@scr_str_concat_parts(");

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
