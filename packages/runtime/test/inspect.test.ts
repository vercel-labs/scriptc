import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_inspect");

// Compiles the C-side oracle test once. Built with ASan + the RC audit so
// the run also proves the inspect engine neither leaks nor double-frees
// across every rendered frame.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address",
    "-DSCR_RC_AUDIT",
    // The deprecate case reaches the symbol unit, whose unreachable
    // diagnostics would otherwise drag their units in: drop them.
    "-ffunction-sections",
    "-o",
    bin,
    join(testDir, "test_inspect.c"),
    join(testDir, "../src/scr_inspect.c"),
    // The inspect color/style tables the static rendering and styleText
    // share (scr_inspect.c reads them through scr_util_style.h).
    join(testDir, "../src/scr_util_style.c"),
    // scr_insp_dyn drives the layout engine through parsed JSON trees;
    // the JSON module and its dependencies join the link (scr_closure.c:
    // releasing a dyn tree releases SCR_DYN_FUNC boxes' closures).
    join(testDir, "../src/scr_json.c"),
    // A Proxy constructor's get trap (the custom inspect hook's prototype
    // check) runs through the proxy entry points this unit installs.
    join(testDir, "../src/scr_dyn_proxy_ops.c"),
    join(testDir, "../src/scr_bigint.c"),
    join(testDir, "../src/scr_map.c"),
    join(testDir, "../src/scr_union.c"),
    join(testDir, "../src/scr_closure.c"),
    join(testDir, "../src/scr_string.c"),
    join(testDir, "../src/scr_number.c"),
    join(testDir, "../src/scr_array.c"),
    join(testDir, "../src/scr_arena.c"),
    join(testDir, "../src/scr_bytes.c"),
    join(testDir, "../src/scr_shared.c"),
    join(testDir, "../src/scr_lib.c"),
    join(testDir, "../src/scr_hash.c"),
    join(testDir, "../src/scr_console.c"),
    // console.table's own reads (its typed-view failure case).
    join(testDir, "../src/scr_console_native.c"),
    // node:assert's AssertionError class (the real-AssertionError cases).
    join(testDir, "../src/scr_assert.c"),
    join(testDir, "../src/scr_path.c"),
    join(testDir, "../src/scr_url.c"),
    join(testDir, "../src/scr_url_params.c"),
    join(testDir, "../src/scr_error.c"),
    join(testDir, "../src/scr_exception.c"),
    join(testDir, "../src/scr_object.c"),
    join(testDir, "../src/scr_cycle.c"),
    join(testDir, "../src/scr_alloc.c"),
    // A promise value renders through the async core's state accessors
    // (scr_promise_is_pending, scr_promise_is_rejected and the settled-value
    // reader), so the async core joins the link. Its fs references
    // (readFile, writeFile and copyFile promises) pull the units that
    // define them, built in their SCR_FS_FLAGS shape.
    join(testDir, "../src/scr_async.c"),
    // The promise renderings (#5547) read the settled value and reason
    // through the checked-dynamic promise entry points.
    join(testDir, "../src/scr_async_dyn.c"),
    // Its process-wide listener bookkeeping reaches the events unit.
    join(testDir, "../src/scr_events.c"),
    // util.deprecate composes V8's TypeError message for a non-object
    // argument, and a symbol there takes its own renderer, not the
    // inspector's (no stylize callback runs for a message).
    join(testDir, "../src/scr_util_callable.c"),
    join(testDir, "../src/scr_symbol.c"),
    // The symbol unit reads the global object through this unit.
    join(testDir, "../src/scr_node_builtin.c"),
    // scr_bytes_io.c's Buffer.from object walk checks the compiled frames'
    // stack guard, whose overflow report scr_context.c defines.
    join(testDir, "../src/scr_context.c"),
    join(testDir, "../src/scr_bytes_io.c"),
    join(testDir, "../src/scr_fs_bytes_write.c"),
    join(testDir, "../src/scr_fs_flags.c"),
    join(testDir, "../src/scr_fs_cp.c"),
    "-DSCR_FS_FLAGS",
    ...(process.platform === "linux"
      ? ["-D_GNU_SOURCE", "-Wl,--gc-sections", "-lm"]
      : ["-Wl,-dead_strip"]),
  ]);
});

// Runs against the committed case file (generated once from Node v24's
// util.inspect via gen-inspect-cases.mjs — see that file to regenerate).
// Covers number formatting (-0, exponents), the string quoting ladder
// (single→double→backtick, C0/C1/DEL/lone-surrogate escapes, the
// 10000-char cap, per-line ` +` continuations), the layout engine over
// JSON trees (break-length edges, grid grouping, depth placeholders,
// unicode widths), and Buffer's <Buffer ..> form; the file pins Node's
// byte-exact answers.
test("util.inspect engine matches Node on committed oracle cases", async () => {
  const { stderr } = await execFileAsync(bin, [join(testDir, "inspect-cases.txt")]);
  expect(stderr.trim()).toMatch(/^(\d+)\/\1 cases passed$/);
});
