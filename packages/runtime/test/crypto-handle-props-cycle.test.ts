import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const mbedtls = join(testDir, "../vendor/mbedtls");
const bin = join(testDir, "build", "test_crypto_handle_props_cycle");

// The core the three crypto units read, plus the handle-property unit that
// owns their tables (scr_dyn_handle_props.c) and the dyn-invoke unit its
// member queries reach.
const SOURCES = [
  "scr_shared.c",
  "scr_bytes.c",
  "scr_bytes.test.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_zlib.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_string.c",
  "scr_array.c",
  "scr_arena.c",
  "scr_map.c",
  "scr_exception.c",
  "scr_error.c",
  "scr_number.c",
  "scr_console.c",
  "scr_closure.c",
  "scr_ffi.c",
  "scr_object.c",
  "scr_union.c",
  "scr_cycle.c",
  "scr_alloc.c",
  "scr_json.c",
  "scr_inspect.c",
  "scr_util_style.c",
  "scr_bigint.c",
  "scr_async.c",
  "scr_context.c",
  "scr_async_dyn.c",
  "scr_events.c",
  "scr_child.c",
  "scr_path.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_dyn_invoke.c",
  "scr_dyn_handle_props.c",
  "scr_cipher.c",
  "scr_dh.c",
  "scr_ecdh.c",
] as const;

// Built with ASan, UBSan and the RC audit: test_crypto_handle_props_cycle.c
// runs a collection pass and checks that a crypto handle whose own property
// refers back to it is reclaimed, so a clean exit also proves nothing the
// three classes allocate outlives its handle.
beforeAll(async () => {
  const mbedtlsSources = (await readdir(join(mbedtls, "library")))
    .filter((name) => !name.startsWith(".") && name.endsWith(".c"))
    .sort();
  await buildCFixture({
    output: bin,
    sources: [
      join(testDir, "test_crypto_handle_props_cycle.c"),
      ...SOURCES.map((name) => join(srcDir, name)),
      ...mbedtlsSources.map((name) => join(mbedtls, "library", name)),
    ],
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-Wno-missing-field-initializers",
      "-fsanitize=address,undefined",
      "-DSCR_RC_AUDIT",
      "-DSCR_JS_OBJECT_MODEL",
      "-Wno-deprecated-declarations",
      "-I",
      srcDir,
      "-I",
      join(mbedtls, "include"),
      "-I",
      join(mbedtls, "library"),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    ],
    libraries: process.platform === "linux" ? ["-lz", "-lm"] : ["-lz"],
  });
}, 300_000);

test("crypto handle own-property tables are traced with their handle", async () => {
  const { stderr } = await execFileAsync(bin, [], {
    env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
  });
  expect(stderr.trim().split("\n").pop()).toMatch(/^(\d+)\/\1 cases passed$/);
}, 300_000);
