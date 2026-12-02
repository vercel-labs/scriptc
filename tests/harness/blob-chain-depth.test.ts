/* A Blob's chain depth comes from program data. Nesting a file-backed Blob
 * 200000 times used to recurse once per level when the bytes were read and
 * again when the chain was freed (a sanitized run dies of stack overflow),
 * and building each level from the same empty sub-Blob twice used to cost
 * two validations per path, so forty doublings never finished. Both walks
 * are iterative now, and each distinct file part is asked once. The fixtures
 * run as compiled binaries only: Node's own blob reader recurses too and
 * throws RangeError after a few thousand levels. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const entry = join(repoRoot, "tests/fixtures/blob-chain-depth/main.ts");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/blob-chain-depth");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let binary = "";
let dir = "";

async function run(file: string, levels: string, mode: string): Promise<string> {
  const { stdout } = await execFileAsync(binary, [file, levels, mode], {
    encoding: "utf8",
    timeout: 120_000,
  });
  return stdout;
}

describe("a Blob chain built at depth", () => {
  beforeAll(async () => {
    mkdirSync(outDir, { recursive: true });
    const result = await compile(entry, { outPath: join(outDir, "main"), outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    binary = result.binaryPath;
    dir = mkdtempSync(join(tmpdir(), "scriptc-blob-depth-"));
  }, 600_000);

  afterAll(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  test("nesting a file-backed Blob 200000 deep reads and frees without recursing", async () => {
    const file = join(dir, "nested.txt");
    writeFileSync(file, "hello");
    expect(await run(file, "200000", "nest")).toBe("built 200005\nread 200005\n");
  }, 180_000);

  test("forty doublings of an empty file Blob validate once per level", async () => {
    const file = join(dir, "empty.bin");
    writeFileSync(file, "");
    expect(await run(file, "40", "double")).toBe("built 0\nread 0\n");
  }, 60_000);

  test("a file changed under a deep chain still rejects the read", async () => {
    const file = join(dir, "changed.bin");
    writeFileSync(file, "");
    expect(await run(file, "40", "double-change")).toBe("built 0\nchanged NotReadableError\n");
  }, 60_000);
});
