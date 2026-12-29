import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { runtimeSrcDir } from "../../packages/compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);

/* Every program-visible way to build a string's code points: Array.from, the
 * spread in an array literal, a helper's Array.from, and a direct call inside
 * try/catch. With the inline array block budget forced small, a 200,000-code-
 * point astral string needs 1.6 MB of slots, so the runtime raises Node's
 * catchable RangeError "Invalid array length" (scr_str_code_points returns
 * NULL with it pending). The emitted call must test the pending exception
 * before reading the array: without that check the program dereferences NULL,
 * and the catch never runs. The small case shows the ordinary path still
 * builds the array. */
const PROGRAM = `function attempt(label: string, run: () => string[]): void {
  try {
    const built = run();
    console.log(label, "ok", built.length, built[0]);
  } catch (error) {
    const e = error as Error;
    console.log(label, e.name, e.message);
  }
}

function codepoints(text: string): string[] {
  return Array.from(text);
}

function first(items: string[]): string {
  return items[0];
}

const small = "a\\u{1F600}b";
const astral = "\\u{1F600}".repeat(200000);

attempt("small", () => Array.from(small));
attempt("array-from", () => Array.from(astral));
attempt("spread", () => [...astral]);
attempt("helper", () => codepoints(astral));

try {
  // A read through a string[] parameter keeps Array.from from folding to the
  // code-point count: the array itself is built and then used.
  console.log("direct", first(Array.from(astral)));
} catch (error) {
  const e = error as Error;
  console.log("caught", e.name, e.message);
}
console.log("after catch");
`;

test("Array.from, spread and a helper check the code-point RangeError before using the array", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-codepoints-limit-"));
  const oldRuntime = process.env["SCRIPTC_TEST_RUNTIME_SRC_DIR"];
  const oldCache = process.env["SCRIPTC_CACHE_DIR"];
  const oldNoCache = process.env["SCRIPTC_NO_CACHE"];
  try {
    // A copy of the runtime sources with the inline block budget lowered:
    // 1 MiB stands in for the length a 32-bit size_t would let wrap near
    // 4 GiB. sanitize's driver build compiles these sources, so the define
    // reaches the object under test.
    const src = join(dir, "runtime-src");
    await cp(runtimeSrcDir(), src, { recursive: true });
    // scr_number.c includes ../vendor/ryu/d2s.c: the vendor tree lives
    // beside the source directory, as in the installed package.
    await cp(join(runtimeSrcDir(), "..", "vendor"), join(dir, "vendor"), { recursive: true });
    const arrayC = join(src, "scr_array.c");
    await writeFile(
      arrayC,
      "#define SCR_ARR_INLINE_MAX_BYTES (1048576u)\n" + (await readFile(arrayC, "utf8")),
    );
    process.env["SCRIPTC_TEST_RUNTIME_SRC_DIR"] = src;
    process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
    process.env["SCRIPTC_NO_CACHE"] = "1";

    const entry = join(dir, "main.ts");
    await writeFile(entry, PROGRAM);
    const result = await compile(entry, {
      backend: "llvm",
      sanitize: true,
      outDir: dir,
      outPath: join(dir, "program"),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;

    const { stdout, stderr } = await exec(result.binaryPath, [], { encoding: "utf8" });
    expect(stderr).not.toContain("AddressSanitizer");
    expect(stdout.split("\n").filter((line) => line !== "")).toEqual([
      "small ok 3 a",
      "array-from RangeError Invalid array length",
      "spread RangeError Invalid array length",
      "helper RangeError Invalid array length",
      "caught RangeError Invalid array length",
      "after catch",
    ]);
  } finally {
    if (oldRuntime === undefined) delete process.env["SCRIPTC_TEST_RUNTIME_SRC_DIR"];
    else process.env["SCRIPTC_TEST_RUNTIME_SRC_DIR"] = oldRuntime;
    if (oldCache === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = oldCache;
    if (oldNoCache === undefined) delete process.env["SCRIPTC_NO_CACHE"];
    else process.env["SCRIPTC_NO_CACHE"] = oldNoCache;
    await rm(dir, { recursive: true, force: true });
  }
}, 600000);
