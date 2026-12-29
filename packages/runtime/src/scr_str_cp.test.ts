import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));

/* The optional code-point unit against CPython's str behaviour and Go's
 * utf8.DecodeRuneInString, including astral characters and invalid bytes. */
test("code-point and byte string operations match the reference semantics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cp-"));
  try {
    const bin = join(dir, "strcp");
    await exec("zig", [
      "cc",
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-D_GNU_SOURCE",
      join(runtime, "scr_str_cp.test.c"),
      join(runtime, "scr_str_cp.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
      "-lm",
      "-lunwind",
      "-o",
      bin,
    ]);
    const result = await exec(bin, [], { timeout: 120000 });
    expect(result.stdout).not.toContain("FAILED");
    expect(result.stdout.endsWith("string code-point checks passed\n")).toBe(true);
    expect(result.stderr).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 180000);

function hasClang(): boolean {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* The failing-first sanitized repro: raw-byte strings with truncated
 * sequences driven through UTF-8 consumers (charCodeAt, UTF-16 length,
 * padStart/padEnd) must stay inside their allocations. Built with
 * AddressSanitizer so a read past the buffer fails the test rather than
 * corrupting quietly; leak detection is off because the contract's
 * unfreed test strings are intentional. */
test.skipIf(!hasClang())(
  "truncated raw-byte strings stay in bounds under ASan",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cp-asan-"));
    try {
      const bin = join(dir, "strcp-asan");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-g",
        "-fsanitize=address",
        "-D_GNU_SOURCE",
        join(runtime, "scr_str_cp.test.c"),
        join(runtime, "scr_str_cp.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        "-lm",
        "-lunwind",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], {
        timeout: 120000,
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
      });
      expect(result.stderr).not.toContain("AddressSanitizer");
      expect(result.stdout.endsWith("string code-point checks passed\n")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  180000,
);

function hasZig(): boolean {
  try {
    execFileSync("zig", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* With the inline block budget forced small, a 200,000-code-point astral
 * string reaches the checked size a 32-bit size_t hits only near 4 GiB:
 * code_points must throw Node's RangeError "Invalid array length" instead of
 * allocating a short block and writing past it. */
test.skipIf(!hasClang())(
  "code points past the inline block budget throw RangeError (ASan)",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cp-cap-"));
    try {
      const bin = join(dir, "strcp-cap");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-g",
        "-fsanitize=address",
        "-D_GNU_SOURCE",
        "-DSCR_TEST_INLINE_ARRAY_LIMIT",
        "-DSCR_ARR_INLINE_MAX_BYTES=1048576",
        "-DSCR_TEST_SEARCH_SCRATCH_LIMIT",
        "-DSCR_STR_SEARCH_SCRATCH_MAX=65536",
        join(runtime, "scr_str_cp.test.c"),
        join(runtime, "scr_str_cp.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        "-lm",
        "-lunwind",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], {
        timeout: 120000,
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
      });
      expect(result.stdout).toContain("code points under the inline budget: ok");
      expect(result.stdout).toContain("code points over the inline budget: RangeError");
      expect(result.stdout.endsWith("string code-point checks passed\n")).toBe(true);
      expect(result.stderr).not.toContain("AddressSanitizer");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  180000,
);

/* The same contract on wasm32-wasi, where size_t is 32 bits: on the previous
 * head cap * 8 wrapped near 4 GiB and the header-only block was then written
 * past; the small budget stands in for that length. The unit needs no OS
 * units and no clock(), so the fixture links this minimal set and runs under
 * Node's WASI. */
const WASM_SOURCES = [
  "scr_array.c",
  "scr_string.c",
  "scr_str_cp.c",
  "scr_exception.c",
  "scr_error.c",
  "scr_number.c",
  "scr_json.c",
  "scr_bytes.c",
  "scr_alloc.c",
  "scr_context.c",
  "scr_arena.c",
  "scr_map.c",
  "scr_console.c",
  "scr_closure.c",
  "scr_object.c",
  "scr_union.c",
  "scr_cycle.c",
  "scr_hash.c",
  "scr_shared.c",
  "scr_bigint.c",
] as const;

test.skipIf(!hasZig())(
  "code points past the inline block budget throw RangeError on wasm32",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cp-wasm-"));
    try {
      const wasm = join(dir, "strcp.wasm");
      await exec("zig", [
        "cc",
        "-target",
        "wasm32-wasi",
        "-std=c11",
        "-O1",
        "-D_GNU_SOURCE",
        "-D_WASI_EMULATED_SIGNAL",
        "-DSCR_TEST_INLINE_ARRAY_LIMIT",
        "-DSCR_ARR_INLINE_MAX_BYTES=1048576",
        "-DSCR_TEST_SEARCH_SCRATCH_LIMIT",
        "-DSCR_STR_SEARCH_SCRATCH_MAX=65536",
        join(runtime, "scr_str_cp.test.c"),
        ...WASM_SOURCES.map((source) => join(runtime, source)),
        "-lwasi-emulated-signal",
        "-lm",
        "-o",
        wasm,
      ]);
      const runner = join(dir, "run-wasi.mjs");
      await writeFile(
        runner,
        [
          'import { readFileSync } from "node:fs";',
          'import { WASI } from "node:wasi";',
          'const wasi = new WASI({ version: "preview1", args: [], env: {} });',
          "const module = new WebAssembly.Module(readFileSync(process.argv[2]));",
          "const instance = new WebAssembly.Instance(module, {",
          "  wasi_snapshot_preview1: wasi.wasiImport,",
          "});",
          "wasi.start(instance);",
          "",
        ].join("\n"),
      );
      const result = await exec(process.execPath, ["--no-warnings", runner, wasm], {
        timeout: 120000,
      });
      expect(result.stdout).toContain("code points over the inline budget: RangeError");
      expect(result.stdout.endsWith("string code-point checks passed\n")).toBe(true);
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  180000,
);
