import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("scratch slices lend through lastIndexOf and nested/chained scratch slices, stay heap-owned on escape, and match Node under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-scratch-slice-lending-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "function eqLent(a: string, b: string): boolean {",
        "  return a === b;",
        "}",
        "function matchNegated(csv: string, target: string): number {",
        "  let hits = 0;",
        "  let i = 0;",
        "  while (i < csv.length) {",
        "    let j = csv.indexOf(',', i);",
        "    if (j < 0) j = csv.length;",
        "    const token = csv.slice(i, j);",
        "    if (token.length > 0) {",
        "      if (token.charCodeAt(0) === 45) {",
        "        const rest = token.slice(1);",
        "        if (eqLent(target, rest)) hits -= 10;",
        "      } else {",
        "        if (eqLent(target, token)) hits += 1;",
        "      }",
        "    }",
        "    i = j + 1;",
        "  }",
        "  return hits;",
        "}",
        "function lastSlashPos(p: string, end: number): number {",
        "  const prefix = p.slice(0, end);",
        "  return prefix.lastIndexOf('/');",
        "}",
        "function escapingChain(s: string): string {",
        "  const a = s.slice(1, s.length - 1);",
        "  const b = a.slice(0, a.length);",
        "  return b;",
        "}",
        "const long72 = 'a'.repeat(72);",
        "const long71 = 'b'.repeat(71);",
        "console.log([",
        "  matchNegated('app,-app,other,x,-x,café,-café', 'app'),",
        "  matchNegated('app,-app,other,x,-x,café,-café', 'x'),",
        "  matchNegated('app,-app,other,x,-x,café,-café', 'café'),",
        "  matchNegated(long71 + ',-' + long71, long71),",
        "  matchNegated(long72 + ',-' + long72, long72),",
        "  lastSlashPos('/usr/local/bin/node', 14),",
        "  escapingChain('[short-chain]'),",
        "  escapingChain('[' + long72 + ']'),",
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
    const matchIr = /^define .*@sc_bf_matchNegated\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(matchIr).toContain("@scr_str_slice_scratch");
    expect(matchIr).not.toContain("@scr_str_slice(");

    const slashIr = /^define .*@sc_bf_lastSlashPos(?:\.i32)?\([^]*?^}/gm;
    const slashBodies = [...llvm.matchAll(slashIr)].map((m) => m[0]).join("\n");
    expect(slashBodies).toContain("@scr_str_slice_scratch");
    expect(slashBodies).not.toContain("@scr_str_slice(");

    // Escaping chained slice must invalidate its receiver too so neither escapes stack memory.
    const escIr = /^define .*@sc_bf_escapingChain\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(escIr).toContain("@scr_str_slice(");
    expect(escIr).not.toContain("@scr_str_slice_scratch");

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
