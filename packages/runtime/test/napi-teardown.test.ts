import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const buildDir = join(testDir, "build");
const bin = join(buildDir, "test_napi_teardown");
/* The ext-order case reads the exit verdict, so it runs the same host in
 * the RC-audit build: the module it keeps alive is what the audit reports
 * after the exit collection. The other cases run the plain build, whose
 * kept modules are freed at exit instead of reported. */
const auditBin = join(buildDir, "test_napi_teardown_audit");
const addon = join(buildDir, "napi_teardown_addon.node");

// The units a program that loads an addon links: the runtime's base units,
// the gated units the napi feature selects beside them, and the loader unit
// itself. Same list as napi-lifetime.test.ts.
const RUNTIME_SOURCES = [
  "scr_context.c",
  "scr_shared.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_grapheme.c",
  "scr_array.c",
  "scr_bytes.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_map.c",
  "scr_closure.c",
  "scr_ffi.c",
  "scr_object.c",
  "scr_union.c",
  "scr_exception.c",
  "scr_unwind.c",
  "scr_error.c",
  "scr_console.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_path.c",
  "scr_os.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_json.c",
  "scr_node_builtin.c",
  "scr_async.c",
  "scr_crypto_async.c",
  "scr_child.c",
  "scr_cycle.c",
  "scr_publish.c",
  "scr_region.c",
  "scr_arena.c",
  "scr_itable.c",
  "scr_slots.c",
  "scr_parallel.c",
  "scr_alloc.c",
  "scr_cipher_info.c",
  "scr_ieee754.c",
  "scr_glibc_math.c",
  "scr_async_dyn.c",
  "scr_symbol.c",
  "scr_js_wrapper.c",
  "scr_assert.c",
  "scr_dyn_invoke.c",
  "scr_events.c",
  "scr_napi.c",
].map((file) => join(srcDir, file));

const darwin = process.platform === "darwin";

// Built with ASan: a job that locks or writes loop state the loader freed, or
// a release that reads a freed threadsafe function, is a use after free the
// sanitizer reports and the process fails on.
const HOST_FLAGS = [
  "-std=c11",
  "-O0",
  "-Wall",
  "-Wextra",
  "-fsanitize=address",
  "-DSCR_JS_OBJECT_MODEL",
  "-pthread",
  ...(darwin ? [] : ["-D_GNU_SOURCE"]),
  // The addon resolves napi_* from this executable, as in a compiled
  // program whose link plan exports them.
  darwin ? "-Wl,-export_dynamic" : "-Wl,--export-dynamic",
  "-I",
  srcDir,
];

beforeAll(async () => {
  await mkdir(buildDir, { recursive: true });
  for (const [output, extra] of [
    [bin, []],
    [auditBin, ["-DSCR_RC_AUDIT"]],
  ] as const)
    await buildCFixture({
      output,
      sources: [join(testDir, "test_napi_teardown.c"), ...RUNTIME_SOURCES],
      flags: [...HOST_FLAGS, ...extra],
      libraries: ["-lm"],
    });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-shared",
    "-fPIC",
    "-pthread",
    "-fsanitize=address",
    ...(darwin ? [] : ["-D_GNU_SOURCE"]),
    ...(darwin ? ["-undefined", "dynamic_lookup"] : []),
    "-o",
    addon,
    join(testDir, "test_napi_teardown_addon.c"),
  ]);
}, 600_000);

/** The addon's job is still executing when this returns, so the loader's
 * teardown meets work in flight: it must wait for the job and never publish a
 * completion into a state it released, and it must not free a threadsafe
 * function a final release is still using. */
/** An abort closes a threadsafe function but must not free it while another
 * producer still holds it. This one needs the program's own loop, which the
 * host starts, so it asserts our output and not Node's: Node aborts the
 * process when a producer releases a function its abort already finalized. */
test.skipIf(process.platform === "win32")(
  "releasing a large batch of external buffers stays linear",
  async () => {
    // 20,000 shared stores and 20,000 plain wrappers alive at once, then
    // dropped: a registry scanned per store makes the shared batch quadratic
    // (about 1.3 s in the sanitized build before the change), so each store's
    // finalizers have to be found by its address. The plain wrappers are the
    // same batch against the registry that was already keyed that way, and
    // the bound is generous enough for the sanitized lane's slower runs.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "shared-batch", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    const lines = native.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^p16 shared disposed=20000 elapsed_ms=\d+$/);
    expect(lines[1]).toMatch(/^p16 wrapper disposed=20000 elapsed_ms=\d+$/);
    const elapsed = (line: string): number => Number(/elapsed_ms=(\d+)$/.exec(line)![1]);
    expect(elapsed(lines[0]!)).toBeLessThan(600);
    expect(elapsed(lines[1]!)).toBeLessThan(600);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "an external buffer's finalizer runs after the environment cleanup hooks",
  async () => {
    // The addon's cleanup hook reads the storage its external buffer presents,
    // so the finalizer that frees it has to come after the hooks, as it does
    // in Node, where the hooks run before the remaining handles are collected.
    // The host keeps the module alive (the buffer must outlive main), so the
    // exit-time RC audit reports the module's live strings: the run exits 99
    // by design and the assertions are the output order.
    const native = await execFileAsync(auditBin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "ext-order", ASAN_OPTIONS: "detect_leaks=0" },
    }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error);
    expect(native.stdout?.trimEnd().split("\n")).toEqual([
      "p15 registered",
      "p15 hook value=7",
      "p15 finalize value=7",
    ]);
    expect(native.stderr).toContain("scriptc RC AUDIT FAILED");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a batch of tagged and wrapped objects is torn down in linear time",
  async () => {
    // 20,000 objects, each tagged and wrapped, all dropped at once: every
    // disposal finds that object's tag and finalizer by its address. A lookup
    // that walks a registry of every record costs the batch's length per
    // object (about 1.5 M record visits for this batch before the identity
    // index), and the bound is generous enough for the sanitized lane.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "tagged-batch", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    const lines = native.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^p18 tagged disposed=20000 elapsed_ms=\d+$/);
    expect(Number(/elapsed_ms=(\d+)$/.exec(lines[0]!)?.[1])).toBeLessThan(600);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a batch of weak references is cleared in linear time",
  async () => {
    // 20,000 weak references whose 20,000 targets all die together: the
    // weak-clear hook finds each reference by its target. Walking every
    // reference for every freed object is 400 M steps (seconds in this lane);
    // the bound is generous enough for the sanitized lane's slower runs.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "weak-batch", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    const lines = native.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^p19 weak cleared=20000 elapsed_ms=\d+$/);
    expect(Number(/elapsed_ms=(\d+)$/.exec(lines[0]!)?.[1])).toBeLessThan(600);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a buffer record leaves its storage's list as the storage dies at teardown",
  async () => {
    // Each wrap follows an ArrayBuffer's storage and the addon's strong
    // references are the storages' last owners. An object finalizer drops
    // them while the teardown runs its object finalizers, so every storage
    // dies there: its record has to be unlinked then. With the storage hook
    // already disabled, the record kept pointing at freed storage and the
    // storage list's later drain followed it again, which the sanitizer lane
    // reports as a double free. Each buffer's finalizer runs exactly once.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "buffer-record", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    expect(native.stdout.trimEnd().split("\n")).toEqual([
      "p17 registered=4",
      "p17 after-drop buffers=4",
      "p17 records=4 finalizers=4",
    ]);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "an aborted threadsafe function outlives the producer that holds it",
  async () => {
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "tsfn-abort", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    // The abort closes the function while the producer still holds it, so
    // the producer's call answers closing rather than touching freed memory.
    // The finalize belongs to the release that follows, never to the abort:
    // a run that frees closed functions reports it before the call.
    const lines = native.stdout.trimEnd().split("\n");
    // The holder waits for the finalize rather than for a clock, so the
    // report says whether the function was freed while it still held one:
    // seen_finalize=0 means it was still allocated when the call ran.
    expect(lines.slice(0, 2)).toEqual(["p10 started", "p10 abort ok"]);
    // The producer that was told napi_closing stops using the function and
    // never releases its thread reference; the function still finalizes,
    // whether that lands before or after the refused call. seen_finalize
    // reports which, and finalized_after 1 is the guarantee: by the time the
    // holder has waited, the finalize has run.
    expect(lines.some((line) => line.startsWith("p10 call closing"))).toBe(true);
    expect(lines).toContain("p10 finalize");
    expect(lines).toContain("p10 finalized_after 1");
    expect(lines[lines.length - 1]).toBe("p10 loop done");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a producer the addon keeps outlives the loop until it releases",
  async () => {
    // The function is unref'd, so the loop returns while the addon's own
    // thread still holds it. Teardown must wait for that thread's call and
    // free only after the refused call spends its reference; a run that waits
    // for an explicit release never finishes, because a conforming addon does
    // not release after napi_closing.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, NAPI_FIXTURE_MODE: "tsfn-outside", ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    expect(native.stdout.trimEnd().split("\n")).toEqual([
      "p14 producer started",
      "p14 tsfn finalize",
      "p14 instance finalize closing_call=1",
    ]);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "an aborted threadsafe function with a queued item still finalizes",
  async () => {
    // The item is queued and the abort arrives before the loop runs, so the
    // turn that drops the item is the last work the function has: a drain
    // that decided the function was finished before emptying the queue would
    // leave it allocated with no wakeup left to finalize it.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: {
        ...process.env,
        NAPI_FIXTURE_MODE: "tsfn-abort-queued",
        ASAN_OPTIONS: "detect_leaks=0",
      },
    });
    expect(native.stderr).toBe("");
    expect(native.stdout.trimEnd().split("\n")).toEqual([
      "p11 queued",
      "p11 abort ok",
      "p11 release ok",
      "p11 dropped",
      "p11 finalize",
      "p11 tick",
      "p11 loop done",
    ]);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "an unref'd threadsafe function survives until its cleanup hook releases it",
  async () => {
    // The addon keeps an unref'd threadsafe function and releases it from
    // napi_add_env_cleanup_hook, which runs after the loop stopped: a loop
    // stop that freed the function first would leave the hook releasing
    // memory that is already gone.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: {
        ...process.env,
        NAPI_FIXTURE_MODE: "tsfn-hook-release",
        ASAN_OPTIONS: "detect_leaks=0",
      },
    });
    expect(native.stderr).toBe("");
    expect(native.stdout.trimEnd().split("\n")).toEqual([
      "p12 tsfn ready",
      "p12 loop done",
      "p12 released from cleanup hook",
      "p12 finalize",
      "p12 instance data finalized",
    ]);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a burst of queued threadsafe-function calls is delivered in one loop turn",
  async () => {
    // A dispatch pass delivers one callback, so the loop has to come straight
    // back while items remain. A pass that clears the wake and leaves the rest
    // for an unrelated wakeup stalls the burst for a second an item.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: {
        ...process.env,
        NAPI_FIXTURE_MODE: "tsfn-burst",
        ASAN_OPTIONS: "detect_leaks=0",
      },
    });
    expect(native.stderr).toBe("");
    const lines = native.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe("p13 queued");
    expect(lines).toContain("p13 delivered 1000");
    const elapsed = Number(/elapsed_ms=(\d+)/.exec(native.stdout)?.[1]);
    expect(elapsed).toBeLessThan(1000);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "teardown meets a running job and in-flight threadsafe-function releases",
  async () => {
    // Leak detection off: the fixture deliberately exits with the addon's
    // async-work record outstanding (the loop stops before its completion
    // runs, so the addon never deletes it). The subject here is the use
    // after free, which ASan still reports.
    const native = await execFileAsync(bin, [addon], {
      timeout: 120_000,
      env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
    });
    expect(native.stderr).toBe("");
    expect(native.stdout.trimEnd().split("\n")).toEqual([
      "p9 job queued",
      "p9 tsfn queued",
      "p9 release spawned",
      "p9 job execute done",
      // The stalled producer was told the function closed (closing=1) rather
      // than blocking the shutdown, and the item it left queued came back
      // through call_js_cb with a NULL env before the function finalized.
      "p9 tsfn finalize undelivered=1 closing=1",
    ]);
  },
);
