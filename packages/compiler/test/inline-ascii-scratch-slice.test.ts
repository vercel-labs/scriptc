import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("inline ASCII scratch slice fast path matches Node across all edge cases under release and ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-inline-scratch-slice-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "function eqSlice(s: string, a: number, b: number, target: string): boolean {",
        "  return s.slice(a, b) === target;",
        "}",
        "function eqSubstr(s: string, a: number, b: number, target: string): boolean {",
        "  return s.substring(a, b) === target;",
        "}",
        "function eqFrom(s: string, a: number, target: string): boolean {",
        "  return s.slice(a) === target;",
        "}",
        "function hashProbe(m: Map<string, number>, s: string, a: number, b: number): number {",
        "  const k = s.slice(a, b);",
        "  return m.get(k) ?? -1;",
        "}",
        "function regexReplaceAndSlice(s: string): string {",
        "  const replaced = s.replace(/[0-9]+/g, 'N');",
        "  return replaced.slice(0, 5) === 'itemN' ? replaced : 'no';",
        "}",
        "const m = new Map<string, number>([",
        "  ['hello', 10],",
        "  ['x', 20],",
        "  ['', 30],",
        "  ['a'.repeat(71), 71],",
        "  ['a'.repeat(72), 72],",
        "  ['café', 99],",
        "]);",
        "const ascii72 = 'a'.repeat(72);",
        "const ascii71 = 'a'.repeat(71);",
        "console.log([",
        "  eqSlice('hello world', 0, 5, 'hello'),",
        "  eqSlice('hello world', 6, 11, 'world'),",
        "  eqSlice('hello world', 1.9, 5.7, 'ello'),",
        "  eqSlice('hello world', 0, 1, 'h'),",
        "  eqSlice('hello world', 3, 3, ''),",
        "  eqSlice('hello world', 5, 2, ''),",
        "  eqSlice('hello world', -5, 11, 'world'),",
        "  eqSlice('hello world', 0, -6, 'hello'),",
        "  eqSlice('hello world', NaN, 5, 'hello'),",
        "  eqSlice('hello world', 0, NaN, ''),",
        "  eqSlice('hello world', -Infinity, Infinity, 'hello world'),",
        "  eqSlice('hello world', -0, 5, 'hello'),",
        "  eqSlice('hello world', 0, 9999, 'hello world'),",
        "  eqSlice('xx' + ascii71 + 'yy', 2, 73, ascii71),",
        "  eqSlice('xx' + ascii72 + 'yy', 2, 74, ascii72),",
        "  eqSlice('xxcaféyy', 2, 6, 'café'),",
        "  eqSubstr('hello world', 5, 0, 'hello'),",
        "  eqSubstr('hello world', -3, 5, 'hello'),",
        "  eqSubstr('hello world', 6, 11, 'world'),",
        "  eqFrom('hello world', 6, 'world'),",
        "  eqFrom('hello world', -5, 'world'),",
        "  hashProbe(m, 'xxhelloyy', 2, 7),",
        "  hashProbe(m, 'xxxyy', 2, 3),",
        "  hashProbe(m, 'xx' + ascii71 + 'yy', 2, 73),",
        "  hashProbe(m, 'xx' + ascii72 + 'yy', 2, 74),",
        "  hashProbe(m, 'xxcaféyy', 2, 6),",
        "  regexReplaceAndSlice('item123-end456'),",
        "].join(','));",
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
    const fnIr = /^define .*@sc_bf_eqSlice(?:\.i32)?\([^]*?^}/gm;
    const bodies = [...llvm.matchAll(fnIr)].map((m) => m[0]).join("\n");
    expect(bodies).toContain("sslice.fast");
    expect(bodies).toContain("@llvm.memcpy.p0.p0.i64");
    expect(bodies).toContain("cold");
    const memcpyDecls = llvm.match(/^declare .*@llvm\.memcpy\.p0\.p0\.i64\(/gm) ?? [];
    expect(memcpyDecls.length).toBe(1);

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
