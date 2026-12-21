import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const base = join(import.meta.dirname, "../..", "node_modules/.cache");
mkdirSync(base, { recursive: true });

async function run(source: string): Promise<string> {
  const outDir = mkdtempSync(join(base, "codepointat-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return "";
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

// `codePointAt` over every index of a string, coalesced with a number. The
// index is a counter bounded by the length, so the lowering inlines the
// UTF-16 unit read and the surrogate-pair check as a plain double. The
// values must match Node: a pair at the end, a lone surrogate, and NaN for
// everything past the end through the coalescing default.
const SCAN = `
function scan(text: string): string {
  const parts: number[] = [];
  for (let i = 0; i < text.length; i++) {
    parts.push(text.codePointAt(i) ?? -1);
  }
  return parts.join(",");
}
for (const text of [
  "abc",
  "a😀b",
  "😀",
  "😀😀",
  "\\uD800",
  "\\uDC00",
  "x\\uD800",
  "x\\uDC00y",
  "\\uD83D\\uDE00\\uD83D\\uDE01",
  "\\u0000\\u007f\\u0080\\u07ff\\u0800\\uffff",
]) console.log(scan(text));
`;

test("codePointAt matches Node for pairs, lone surrogates and the end of the string", async () => {
  const stdout = await run(SCAN);
  expect(stdout).toBe(
    [
      "97,98,99",
      "97,128512,56832,98",
      "128512,56832",
      "128512,56832,128512,56832",
      "55296",
      "56320",
      "120,55296",
      "120,56320,121",
      "128512,56832,128513,56833",
      "0,127,128,2047,2048,65535",
      "",
    ].join("\n"),
  );
});

test("out-of-range, negative, NaN and fractional indexes match Node", async () => {
  const stdout = await run(`
function at(text: string, index: number): number {
  for (let i = 0; i < text.length; i++) {
    const value = text.codePointAt(index) ?? -1;
    return i === 0 ? value : -2;
  }
  return -3;
}
const text = "a😀b";
for (const index of [-1, NaN, 1.5, 0.9, 10, 2, 1, 0]) {
  console.log(index, at(text, index), text.codePointAt(index) ?? -1);
}
`);
  // ToIntegerOrInfinity: NaN and -1 read at 0, 1.5 at 1, 0.9 at 0; past
  // the end reads undefined, which the coalescing default answers.
  expect(stdout).toBe(
    [
      "-1 -1 -1",
      "NaN 97 97",
      "1.5 128512 128512",
      "0.9 97 97",
      "10 -1 -1",
      "2 56832 56832",
      "1 128512 128512",
      "0 97 97",
      "",
    ].join("\n"),
  );
});
