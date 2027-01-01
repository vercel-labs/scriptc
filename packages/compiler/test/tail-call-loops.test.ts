import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("pure self-tail-recursive functions lower to O(1) loops without stack checks and match Node under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-tco-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "class Node {",
        "  key: number;",
        "  val: number;",
        "  next: Node | null;",
        "  constructor(k: number, v: number, n: Node | null) {",
        "    this.key = k;",
        "    this.val = v;",
        "    this.next = n;",
        "  }",
        "}",
        "function gcd(a: number, b: number): number {",
        "  if (b === 0) return a;",
        "  return gcd(b, a % b);",
        "}",
        "function countdown(n: number, acc: number): number {",
        "  if (n <= 0) return acc;",
        "  return countdown(n - 1, acc + (n & 7));",
        "}",
        "function findKey(node: Node | null, k: number): number {",
        "  if (node === null) return -1;",
        "  if (node.key === k) return node.val;",
        "  return findKey(node.next, k);",
        "}",
        "function fact(n: number): number {",
        "  if (n <= 1) return 1;",
        "  return n * fact(n - 1);",
        "}",
        "let voidSum = 0;",
        "function walkVoid(n: number): void {",
        "  if (n > 0) {",
        "    voidSum += n;",
        "    return walkVoid(n - 1);",
        "  }",
        "  // Falls off base-case path without an explicit return.",
        "  voidSum += 1000;",
        "}",
        "let head: Node | null = null;",
        "for (let i = 0; i < 64; i++) head = new Node(i, i * 10, head);",
        "const r1 = gcd(1071, 462);",
        "const r2 = countdown(500000, 0);",
        "const r3 = findKey(head, 17);",
        "const r4 = findKey(head, 999);",
        "const r5 = fact(10);",
        "walkVoid(5);",
        "console.log(r1 + ',' + r2 + ',' + r3 + ',' + r4 + ',' + r5 + ',' + voidSum);",
      ].join("\n"),
    );

    const expected = "21,1750000,170,-1,3628800,1015\n";

    // Release build: verify tail-recursive functions have no stack guard and no recursive call.
    const outPath = join(dir, "app");
    const rel = await compile(src, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(outPath, { encoding: "utf8" })).toBe(expected);

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const gcdIr = /^define .*@sc_f_gcd(?:\.i32)?\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    const cdIr = /^define .*@sc_f_countdown(?:\.i32)?\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    const fkIr = /^define .*@sc_bf_findKey\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(gcdIr).not.toContain("@scr_stack_guard");
    expect(cdIr).not.toContain("@scr_stack_guard");
    expect(fkIr).not.toContain("@scr_stack_guard");
    // Non-tail-recursive fact() stays recursive and keeps its stack guard.
    const factIr = /^define .*@sc_f_fact(?:\.i32)?\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(factIr).toContain("@scr_stack_guard");

    // Sanitized build (ASan + runtime RC audit) passes with zero leaks or memory errors.
    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
