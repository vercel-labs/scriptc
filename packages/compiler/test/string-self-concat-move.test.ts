import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("3+-part string self-concat with empty prefix or top-level binding moves head safely with Node parity", async () => {
  const src = `
// 1. Local 3+-part concat with leading empty string literal ("" + s + a + b)
function emptyPrefixLoop(n: number): string {
  let s = "head:";
  const tag = "xy";
  for (let k = 0; k < n; k++) {
    s = "" + s + "[" + tag + "]";
  }
  return s.slice(0, 20) + ":" + String(s.length);
}

// 2. Module-level binding appended in 3+-part template and multi-part concat loops
let topBuf = "top:";
for (let k = 0; k < 200; k++) {
  topBuf = \`\${topBuf}[\${k % 17}]\`;
}
let topSingle = "s:";
for (let k = 0; k < 200; k++) {
  topSingle += "a";
}

// 3. Aliasing (s = s + s), external live alias, slice-before-append, reentrant mutation, and throwing RHS
let shared = "abc";
const kept = shared;
const preSlice = shared.slice(0, 2);
shared = "" + shared + "-" + shared;

let reent = "orig";
function mutateAndReturn(): string {
  reent = "replaced";
  return "!";
}
reent = "" + reent + ":" + mutateAndReturn() + ".";

// Reentrant RHS reassigns a captured string to a fresh heap string and then
// rereads that captured variable (and a helper returning it) in later parts.
function reentrantCaptured(): string {
  let cap = "cap-init-" + String(100);
  function replaceCap(): string {
    cap = "cap-fresh-" + String(200);
    return ":";
  }
  function readCap(): string {
    return cap;
  }
  cap = "" + cap + replaceCap() + cap + "|" + readCap();
  return cap;
}

// Same reentrant reassignment and reread on a module-level (global) string.
let reentGlobal = "glob-init-" + String(300);
function replaceGlobal(): string {
  reentGlobal = "glob-fresh-" + String(400);
  return ":";
}
function readGlobal(): string {
  return reentGlobal;
}
reentGlobal = "" + reentGlobal + replaceGlobal() + reentGlobal + "|" + readGlobal();

let throwing = "safe";
function boom(): string {
  throw new Error("rhs-failed");
}
let caughtMsg = "";
try {
  throwing = "" + throwing + "[" + boom() + "]";
} catch (e) {
  if (e instanceof Error) caughtMsg = e.message;
}

console.log(emptyPrefixLoop(200));
console.log(topBuf.slice(0, 20) + ":" + String(topBuf.length));
console.log(topSingle.slice(0, 10) + ":" + String(topSingle.length));
console.log(kept + "|" + preSlice + "|" + shared);
console.log(reent);
console.log(reentrantCaptured());
console.log(reentGlobal);
console.log(throwing + "|" + caughtMsg);
`;

  const dir = mkdtempSync(join(tmpdir(), "scriptc-str-move-"));
  try {
    const tsFile = join(dir, "repro.ts");
    writeFileSync(tsFile, src);
    const nodeOut = execFileSync(process.execPath, [tsFile], { encoding: "utf8" });

    // Plain release build + LLVM inspection: verify moving runtime helpers are emitted
    const outPath = join(dir, "repro-bin");
    const built = await compile(tsFile, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const llvm = readFileSync(built.llvmPath!, "utf8");
    expect(llvm).toContain("@scr_str_concat_mixed_move");
    expect(llvm).toContain("@scr_str_concat_move");
    const nativeOut = execFileSync(built.binaryPath, [], { encoding: "utf8" });
    expect(nativeOut).toBe(nodeOut);

    // Sanitized build (ASan + runtime RC audit): proves zero UAF/leaks on aliases, reentrancy & throws
    const sanOut = join(dir, "repro-san");
    const sanBuilt = await compile(tsFile, { outPath: sanOut, outDir: dir, sanitize: true });
    expect(sanBuilt.ok).toBe(true);
    if (!sanBuilt.ok) return;
    expect(execFileSync(sanBuilt.binaryPath, [], { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
