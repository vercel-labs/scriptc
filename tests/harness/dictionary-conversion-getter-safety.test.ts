import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

// A checked conversion reads a dictionary source's accessors while it
// copies. The key it read from may be gone by the time the getter returns
// (a getter that deletes its own property), and a throwing getter answers
// no value at all: neither may read the freed key or hand a null value to
// the type checker.
async function run(source: string, hidden: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-dict-getter-"));
  writeFileSync(join(dir, "hidden.mjs"), hidden);
  writeFileSync(join(dir, "main.ts"), source);
  const result = await compile(join(dir, "main.ts"), {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir: dir,
    outPath: join(dir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return "";
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

test("a self-removing dictionary getter's key survives the conversion read", async () => {
  const stdout = await run(
    `import { make } from "./hidden.mjs";
const rec: Record<string, string> = make();
console.log(JSON.stringify(rec));`,
    `export function make() {
  const key = "a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan";
  const o = {};
  Object.defineProperty(o, key, {
    get() {
      delete o["a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan"];
      return "value";
    },
    enumerable: true,
    configurable: true,
  });
  return o;
}`,
  );
  expect(stdout.trim()).toBe(
    `{"a_deliberately_long_dynamic_key_name_that_is_heap_allocated_under_asan":"value"}`,
  );
});

test("a throwing dictionary getter fails the conversion with its own error", async () => {
  const stdout = await run(
    `import { make } from "./hidden.mjs";
try {
  const rec: Record<string, string> = make();
  console.log("converted", Object.keys(rec).length);
} catch (error: any) {
  console.log(error.name, error.message);
}`,
    `export function make() {
  const o = {};
  Object.defineProperty(o, "boom", {
    get() { throw new Error("getter failed"); },
    enumerable: true,
    configurable: true,
  });
  return o;
}`,
  );
  expect(stdout.trim()).toBe("Error getter failed");
});
