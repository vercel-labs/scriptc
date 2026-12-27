import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_reflect_symbol_proxy");

// The object core plus the units its symbol surface links: symbols and the
// well-known hooks (scr_symbol.c), the assertions and global object that
// unit's tables name, the libuv-adjacent dir ops, and the file helpers the
// globals install.
const SOURCES = [
  "scr_json.c",
  "scr_dyn_proxy_ops.c",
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

// Built with ASan + the RC audit: a clean exit also proves the Proxy, handler,
// symbol and descriptor trees this fixture builds are owned once.
beforeAll(async () => {
  await buildCFixture({
    output: bin,
    sources: [
      join(testDir, "test_reflect_symbol_proxy.c"),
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

// The expected failures print through scr_exc_print_uncaught, so their
// texts are pinned here against Node's: the trap's own error survives
// the write, a trapless receiver over a non-extensible target answers
// strict assignment with Node's refusal, a falsish defineProperty trap
// rejects Object.defineProperty with the Proxy wording, and a definition a
// descriptor getter or a trap runs keeps its own TypeError instead of
// becoming Reflect's false answer.
test("symbol keys on Proxy receivers follow OrdinarySetWithOwnDescriptor", async () => {
  const { stdout, stderr } = await execFileAsync(bin);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe(
    [
      `Uncaught RangeError: trap exploded`,
      `Uncaught TypeError: Cannot define property Symbol(s), object is not extensible`,
      `Uncaught TypeError: 'set' on proxy: trap returned falsish for property 'Symbol(s)'`,
      `Uncaught TypeError: Cannot redefine property: Symbol(s)`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '#<Object>'`,
      `Uncaught TypeError: 'defineProperty' on proxy: trap returned falsish for property 'Symbol(s)'`,
      `Uncaught TypeError: Cannot define property inner, object is not extensible`,
      `Uncaught TypeError: Cannot define property inner, object is not extensible`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Object] which has only a getter`,
      `Uncaught TypeError: Cannot set property Symbol(s) of function named() { [native code] } which has only a getter`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of function 'function named() { [native code] }'`,
      `Uncaught TypeError: 'defineProperty' on proxy: trap returned falsish for property 'Symbol(s)'`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '#<Object>'`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Object] which has only a getter`,
      `Uncaught TypeError: Cannot redefine property: Symbol(s)`,
      `Uncaught TypeError: 'defineProperty' on proxy: trap returned falsish for property 'Symbol(s)'`,
      `Uncaught TypeError: 'defineProperty' on proxy: trap returned falsish for property 'Symbol(s)'`,
      `Uncaught TypeError: Cannot set property Symbol(s) of function parent() { [native code] } which has only a getter`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object Object]'`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object Whoa]'`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object Object]'`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object ArrTag] which has only a getter`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object ProtoTag] which has only a getter`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object ProtoTag]'`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '#<Object>'`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cyclic __proto__ value`,
      `Uncaught TypeError: Cannot set property Symbol(s) of [object Array] which has only a getter`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object Object]'`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '[object ObjectProto]'`,
      `Uncaught TypeError: Cannot assign to read only property 'Symbol(s)' of object '#<Object>'`,
      ``,
    ].join("\n"),
  );
});
