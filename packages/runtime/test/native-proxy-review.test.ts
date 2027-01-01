import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_native_proxy_review");

// The object core as the Proxy build compiles it (scr_dyn_proxy.c defines
// SCR_NATIVE_PROXY and includes scr_json.c), the table that installs the
// proxy entry points, and the units their symbol, array and call surfaces
// reach.
const SOURCES = [
  "scr_dyn_proxy.c",
  "scr_dyn_proxy_ops.c",
  "scr_dyn_invoke.c",
  "scr_async_dyn.c",
  "scr_dyn_class_test.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_symbol.c",
  "scr_assert.c",
  "scr_async.c",
  "scr_node_builtin.c",
  "scr_array.c",
  "scr_arena.c",
  "scr_map.c",
  "scr_exception.c",
  "scr_error.c",
  "scr_number.c",
  "scr_console.c",
  "scr_closure.c",
  "scr_object.c",
  "scr_union.c",
  "scr_cycle.c",
  "scr_alloc.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_path.c",
  "scr_bytes.c",
  "scr_shared.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_context.c",
] as const;

// Built with ASan + the RC audit: a clean exit also proves every Proxy,
// handler, symbol and descriptor tree this fixture builds is owned once, and
// a case whose operation keeps using a target or handler a trap released
// fails here with the freed address.
beforeAll(async () => {
  await buildCFixture({
    output: bin,
    sources: [
      join(testDir, "test_native_proxy_review.c"),
      ...SOURCES.map((name) => join(srcDir, name)),
    ],
    flags: [
      "-std=c11",
      "-O1",
      "-ffunction-sections",
      "-Wall",
      "-Wextra",
      "-fsanitize=address",
      "-DSCR_RC_AUDIT",
      ...(process.platform === "linux"
        ? ["-D_GNU_SOURCE", "-Wl,--gc-sections"]
        : ["-Wl,-dead_strip"]),
      "-I",
      srcDir,
    ],
    libraries: process.platform === "linux" ? ["-lm"] : [],
  });
}, 240_000);

// Each case runs in its own process: the traps revoke the Proxy the operation
// is running for, and the answers and TypeErrors are the ones Node 24 gives
// for the same program.
async function runCase(name: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(bin, [name], { encoding: "utf8" });
}

test("ownKeys invariants survive a nested target revoking the wrapper", async () => {
  const { stdout, stderr } = await runCase("own-keys");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [
      `Uncaught TypeError: 'ownKeys' on proxy: trap result did not include 'fixed'`,
      `Uncaught TypeError: Cannot perform 'get' on a proxy that has been revoked`,
      ``,
    ].join("\n"),
  );
});

test("getPrototypeOf reads its target after the trap revokes", async () => {
  const { stdout, stderr } = await runCase("get-prototype");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a trap getter that revokes reports the revocation", async () => {
  const { stdout, stderr } = await runCase("trap-getter");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [
      `Uncaught TypeError: Cannot perform 'get' on a proxy that has been revoked`,
      `Uncaught TypeError: Cannot perform 'get' on a proxy that has been revoked`,
      ``,
    ].join("\n"),
  );
});

test("a set trap that revokes keeps its target alive for the operation", async () => {
  const { stdout, stderr } = await runCase("set-revoke");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [`Uncaught TypeError: Cannot perform 'get' on a proxy that has been revoked`, ``].join("\n"),
  );
});

test("a numeric definition key reaches the trap as its string", async () => {
  const { stdout, stderr } = await runCase("numeric-key");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a nested symbol descriptor lookup survives the revocation it causes", async () => {
  const { stdout, stderr } = await runCase("symbol-descriptor");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a nested revoked callable Proxy has no call kind and cannot be called", async () => {
  const { stdout, stderr } = await runCase("callback-kind");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [`Uncaught TypeError: Cannot perform 'apply' on a proxy that has been revoked`, ``].join("\n"),
  );
});

test("isPrototypeOf's walk notices a handler accessor that revokes it", async () => {
  const { stdout, stderr } = await runCase("prototype-revoke");
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [
      `Uncaught TypeError: Cannot perform 'getPrototypeOf' on a proxy that has been revoked`,
      ``,
    ].join("\n"),
  );
});
