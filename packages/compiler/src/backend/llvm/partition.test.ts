import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { partitionNativeProgram } from "../native-codegen.js";
import { splitSanitizedProgramFile } from "./partition.js";

vi.mock("../native-codegen.js", () => ({ partitionNativeProgram: vi.fn() }));

const directories: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("a sanitized program is divided by the helper and its shards read back lazily", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-partitioned-split-"));
  directories.push(directory);
  const module = join(directory, "program.ll");
  // Larger than the dev single-partition threshold, so the helper's count is
  // more than one for any reasonable host.
  writeFileSync(module, "define i32 @main() {\nentry:\n  ret i32 0\n}\n" + "x".repeat(128 * 1024));
  vi.mocked(partitionNativeProgram).mockImplementation(async (options) => {
    for (const [index, path] of options.outputPaths.entries())
      writeFileSync(path, `define i32 @part${index}() {\nentry:\n  ret i32 ${index}\n}\n`);
    writeFileSync(options.symbolsPath!, "main\npart0\n");
    return { outputPaths: [...options.outputPaths], bytes: options.outputPaths.map(() => 1) };
  });
  const split = await splitSanitizedProgramFile(module, { minimumBytes: 1 });
  expect(split).not.toBeNull();
  expect(split!.shards.length).toBeGreaterThan(1);
  expect(split!.publicSymbols).toEqual(["main", "part0"]);
  expect(split!.shards[1]!.source()).toContain("@part1");
  expect(existsSync(split!.directory)).toBe(true);
  // The caller owns the directory until every shard has been compiled.
  expect(readFileSync(join(split!.directory, split!.shards[0]!.name), "utf8")).toContain("@part0");
  rmSync(split!.directory, { recursive: true, force: true });
});

test("the helper's refusal leaves the caller its single translation unit and no directory", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-partitioned-split-refused-"));
  directories.push(directory);
  const module = join(directory, "program.ll");
  writeFileSync(module, "x".repeat(128 * 1024));
  vi.mocked(partitionNativeProgram).mockResolvedValue(null);
  expect(await splitSanitizedProgramFile(module, { minimumBytes: 1 })).toBeNull();
});

test("a module under the minimum stays one translation unit", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-partitioned-split-small-"));
  directories.push(directory);
  const module = join(directory, "program.ll");
  writeFileSync(module, "define i32 @main() {\nentry:\n  ret i32 0\n}\n");
  expect(await splitSanitizedProgramFile(module)).toBeNull();
  expect(partitionNativeProgram).not.toHaveBeenCalled();
});
