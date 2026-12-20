/* process.dlopen and the Node-API loading core (PR 1): symbol and
 * constructor registration, napi_env and handle scopes, the error info and
 * version queries, and the loader's Node-24-exact errors.
 *
 * The fixture addon is compiled here from a hand-written ABI declaration
 * (tests/napi/addon.c), never from Node's headers: an N-API addon leaves its
 * napi_* symbols undefined and the host resolves them, which is exactly what
 * this lane proves — the compiled program's exported table is the host.
 * Each compiled driver runs beside the Node oracle over the same driver
 * source (driver.ts), and stdout is compared byte for byte. The one
 * deliberate difference is the version line: the runtime reports the Node
 * compatibility target it answers against (24.22.1) and Node-API version 9
 * until the v10 wrappers ship, so those numbers are asserted per side and the
 * addon's reported Node version is checked against the driver's own
 * process.version.
 *
 * A module whose filename getter throws is asserted per side for the same
 * reason: Node opens the shared object before reading the member, so the
 * addon's constructor and initializer have already run by the time the getter's
 * error reaches the caller. The runtime reads the member first, so that error
 * answers the load and nothing runs.
 *
 * Windows is skipped: a real Windows .node links against node.lib's import
 * library (or the win_delay_load_hook), which this header-free fixture does
 * not reproduce; the real-addon conformance lane covers that platform. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/napi");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const flavor = sanitize ? "san" : "plain";
const cacheRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/napi", flavor);

const hasCompiler =
  process.platform !== "win32" &&
  spawnSync(process.env["CC"] ?? "clang", ["--version"], { stdio: "ignore" }).status === 0;

/** A shared object built from one fixture source. macOS addons leave the
 * host symbols undefined (dynamic lookup), Linux allows that by default. */
function buildShared(source: string, name: string): string {
  const outDir = join(cacheRoot, "addons");
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${name}.node`);
  const cc = process.env["CC"] ?? "clang";
  execFileSync(cc, [
    "-O2",
    "-shared",
    "-fPIC",
    join(fixtureDir, source),
    "-o",
    out,
    ...(process.platform === "darwin" ? ["-undefined", "dynamic_lookup"] : []),
  ]);
  return out;
}

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

async function compiledDriver(): Promise<{ binary: string; outDir: string }> {
  const outDir = join(cacheRoot, "driver");
  mkdirSync(outDir, { recursive: true });
  const binary = join(outDir, process.platform === "win32" ? "driver.exe" : "driver");
  const result = await compile(join(fixtureDir, "driver.ts"), {
    outPath: binary,
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  return { binary, outDir };
}

function run(command: string, args: string[], env: Record<string, string>): Run {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, ...env },
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    exitCode: result.status,
  };
}

function nodeRun(mode: string, addon: string): Run {
  return run(process.execPath, [join(fixtureDir, "driver.ts")], {
    NAPI_MODE: mode,
    NAPI_ADDON: addon,
  });
}

describe.skipIf(!hasCompiler)("Node-API addon loading (process.dlopen)", () => {
  test("a symbol-registered addon loads and matches Node", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "load", NAPI_ADDON: addon });
    const oracle = nodeRun("load", addon);
    expect(compiled.exitCode).toBe(0);
    expect(oracle.exitCode).toBe(0);

    const lines = (text: string) => text.trimEnd().split("\n");
    const nativeLines = lines(compiled.stdout);
    const nodeLines = lines(oracle.stdout);
    // Everything but the version numbers is byte-identical (the addon
    // reports the host's Node-API and Node versions; the driver prints its
    // own process.version).
    const shape = (line: string) =>
      line
        .replace(/napi=\d+ node=\d+\.\d+\.\d+/, "napi=<api> node=<node>")
        .replace(/^driver node v[\d.]+$/, "driver node v<node>");
    expect(nativeLines.map(shape)).toEqual(nodeLines.map(shape));
    expect(nativeLines).toContain("driver loaded");

    // The addon's Node version is the runtime's own compatibility target.
    const nativeDriverVersion = /^driver node v([\d.]+)$/m.exec(nativeLines.join("\n"))![1]!;
    const nativeVersionLine = nativeLines.find((line) => line.startsWith("versions"))!;
    expect(nativeVersionLine).toContain(`node=${nativeDriverVersion}`);
    expect(nativeVersionLine).toContain("napi=9");
    expect(nativeVersionLine).toContain("status=0/0");
    expect(nativeVersionLine).toContain("release=node");

    // Node reports its real version and Node-API 10.
    const nodeDriverVersion = /^driver node v([\d.]+)$/m.exec(nodeLines.join("\n"))![1]!;
    const nodeVersionLine = nodeLines.find((line) => line.startsWith("versions"))!;
    expect(nodeVersionLine).toContain(`node=${nodeDriverVersion}`);
    expect(nodeVersionLine).toContain("napi=10");

    // Handle scopes, escaped handles and the last-error table.
    for (const text of [compiled.stdout, oracle.stdout]) {
      expect(text).toContain("handle_scope open=0 close=0");
      expect(text).toContain("escapable open=0 escape=0 twice=12 close=0");
      expect(text).toContain("last_error status=1/0 code=1 message=Invalid argument");
      // PR 2: primitives, strings, symbols, BigInt and Dates round-trip.
      expect(text).toContain("p2 types undef=0 null=1 bool=2/1 global=6/1");
      expect(text).toContain("p2 numbers d=42.5 i32=-5 u32=4294967295 i64=-9007199254740991");
      expect(text).toContain("p2 wrong_kinds num=6 bool=7");
      expect(text).toContain("p2 utf8 bytes=6 text=héllo units=5 latin1bytes=5 trunc=3/hé");
      expect(text).toContain("p2 utf16_pair bytes=4 value=😀");
      expect(text).toContain("p2 latin1 bytes=5 value=café");
      expect(text).toContain("p2 symbol type=5 distinct=0 interned=1");
      expect(text).toContain(
        "p2 bigint_i64 value=-42 lossless=1 u64=18446744073709551615 lossless=1 i64ofmax=-1 lossless=0",
      );
      expect(text).toContain(
        "p2 bigint_words count=2 sign=0 w0=0123456789abcdef w1=fedcba9876543210",
      );
      expect(text).toContain("p2 bigint_negative sign=1 w0=0123456789abcdef w1=fedcba9876543210");
      expect(text).toContain("p2 date is=1 ms=1700000000123 invalid_nan=1");
      expect(text).toContain("p2 coerce zero_bool=0 str_num=42 num_str=42 num_obj=6");
      // Conversion edges, asserted against Node's own answers: infinities
      // convert to 0, Latin-1 takes the low byte of each UTF-16 unit, a
      // buffer that ends mid-pair takes the high surrogate, and invalid
      // UTF-8 is replaced per maximal subpart.
      expect(text).toContain("p2b int64 0 0 0 9223372036854775807 -9223372036854775808");
      expect(text).toContain("p2b latin1 copied=2 bytes=0034");
      expect(text).toContain("p2b utf16 copied=2 u0=0061 u1=d83d");
      // Malformed UTF-8, one line per case, labeled by the case's bytes so a
      // new case never renumbers the others: a stray continuation, an
      // overlong form, a truncated run, a truncated run that ends in a valid
      // character, a bad continuation, a surrogate, a code point above
      // U+10FFFF, a valid sequence followed by a surplus byte, an illegal
      // lead byte, a lead cut by the explicit length, and NAPI_AUTO_LENGTH.
      // Node's answers are the same lines (compared above);
      // node_api_symbol_for registers the key its own decode names, so
      // symbol_same is 1 throughout.
      const utf8Cases = [
        "p2b utf8[80] units=1 fffd",
        "p2b utf8[c080] units=2 fffd fffd",
        "p2b utf8[e08080] units=3 fffd fffd fffd",
        "p2b utf8[e0a0] units=1 fffd",
        "p2b utf8[f09080] units=1 fffd",
        "p2b utf8[f09041] units=2 fffd 0041",
        "p2b utf8[e0a041] units=2 fffd 0041",
        "p2b utf8[e041] units=2 fffd 0041",
        "p2b utf8[eda080] units=3 fffd fffd fffd",
        "p2b utf8[f4908080] units=4 fffd fffd fffd fffd",
        "p2b utf8[e18041] units=2 fffd 0041",
        "p2b utf8[f09f4141] units=3 fffd 0041 0041",
        "p2b utf8[8080] units=2 fffd fffd",
        "p2b utf8[feff] units=2 fffd fffd",
        "p2b utf8[f0808080] units=4 fffd fffd fffd fffd",
        "p2b utf8[e0a08080] units=2 0800 fffd",
        "p2b utf8[e180c2a9] units=2 fffd 00a9",
        "p2b utf8[f09f92a98041] units=4 d83d dca9 fffd 0041",
        "p2b utf8[e09f80] units=3 fffd fffd fffd",
        "p2b utf8[f08fbfbf] units=4 fffd fffd fffd fffd",
        "p2b utf8[c1bf41] units=3 fffd fffd 0041",
        "p2b utf8[616263e0a0] units=4 0061 0062 0063 fffd",
        "p2b utf8[c2] units=1 fffd",
        "p2b utf8[f58284] units=3 fffd fffd fffd",
        "p2b utf8[f58241] units=3 fffd fffd 0041",
        "p2b utf8[f5] units=1 fffd",
        "p2b utf8[f78284] units=3 fffd fffd fffd",
      ];
      for (const line of utf8Cases) expect(text).toContain(`${line} symbol_same=1`);
      // Every case the fixture prints has an expectation above, so a case
      // added to addon.c without one fails here.
      expect(text.match(/p2b utf8\[[0-9a-f]+\] units=/g) ?? []).toHaveLength(utf8Cases.length);
      // PR 3: objects, arrays, properties, prototypes, freeze and seal.
      expect(text).toContain("p3 object set=0 get=1 has=1 own=1 delete=1 after=0");
      expect(text).toContain("p3 array len=3 is=1 first=7 hole=0 had=1 del=1 gone=0");
      expect(text).toContain("p3 length by_property=3 by_name=3");
      expect(text).toContain("p3 numeric set=0 get=0 value=7 has=1 del=1");
      expect(text).toContain("p3 refused_write status=0 kept=1");
      expect(text).toContain("p3 symbol_delete status=0 deleted=0 present=1");
      // The driver's exports inherit an array, so the name walks must cross
      // a non-object prototype without reinterpreting its element storage.
      expect(text).toContain("p3 exports_names count=3");
      expect(text).toContain("p3 all_names count=3");
      expect(text).toContain("p3 frozen_add status=0 present=0");
      expect(text).toContain("p3 getter_only status=0 got=9");
      // The symbol entry is on the array's own table: it is gone after the
      // delete, and the read answers undefined. A non-configurable one stays.
      expect(text).toContain("p3 symbol_array status=0 deleted=1 present=0 back=0");
      expect(text).toContain("p3 symbol_array_fixed status=0 deleted=0 present=1");
      expect(text).toContain("p3 symbol_undefined present=1");
      expect(text).toContain("p3 exports_accessor status=0");
      expect(text).toContain("driver accessor 1");
      expect(text).toContain("p3 names count=2");
      expect(text).toContain("p3 define status=0 enumerable=1 all=2");
      expect(text).toContain("p3 prototype array=6 object=6");
      expect(text).toContain("p3 freeze kept=1 seal_del=0 still=1");
      expect(text).toContain("p3 boxed bigint=6 symbol=6");
      // PR 4: functions, callbacks, this binding, errors and pending
      // exceptions handled inside a callback and across the boundary.
      expect(text).toContain("p4 add 5");
      expect(text).toContain("p4 mul 42");
      expect(text).toContain("p4 this true");
      expect(text).toContain("p4 throw E_BOOM boom message true Error");
      expect(text).toContain("p4 catch Error: kaboom");
      // Requested-but-absent argument slots read undefined; the callback's
      // this is converted as JavaScript's sloppy call does; eighteen nested
      // callbacks unwind without recycling a live parent's scope.
      expect(text).toContain("p4 pad argc=2 types=0/0");
      expect(text).toContain("p4 thiskind 6 6 6 6");
      expect(text).toContain("p4 nest 0");
      // A coercion that throws reports its type status with the user's
      // exception left pending, as Node does.
      expect(text).toContain("p4 coerce_null status=2 pending=1");
      expect(text).toContain("p4 coerce_undefined status=2 pending=1");
      expect(text).toContain("p4 coerce_number status=6 pending=1");
      expect(text).toContain("p4 coerce_string status=3 pending=1");
      // A second byte outside the lead's range invalidates the lead alone.
      // These come from the fixture's second table, which labels its cases
      // p2c so they cannot be confused with the table above.
      expect(text).toContain("p2c utf8[3] units=3 fffd fffd 0041");
      expect(text).toContain("p2c utf8[4] units=3 fffd fffd 0041");
      expect(text).toContain("p2c utf8[5] units=3 fffd fffd 0041");
      // PR 5: externals, references, wrap/unwrap/remove_wrap, finalizers, and type tags.
      expect(text).toContain("p5 external create=0 type=8 get=0 match=1 bad=1");
      expect(text).toContain("p5 ref create=0 ref=0(2) u1=0(1) same=1 u2=0(0) u0=9 del=0 prim=1");
      expect(text).toContain("p5 wrap empty=1 nullcb=1 w1=0 w2=1 unw=0(1) rem=0(1) after=1 fin=0");
      expect(text).toContain("p5 tag t1=0 t2=1 ma=1 mb=0 mun=0 te=0 mext=1");
      // PR 6: ArrayBuffer, SharedArrayBuffer, TypedArray, DataView, and Buffer.
      expect(text).toContain("p6 ab is=1 sab=0 len=16 same=1 det0=0");
      expect(text).toContain("p6 ta is=1 dv=0 buf=1 type=5 len=3 off=4 b0=5");
      expect(text).toContain("p6 dv is=1 ta=0 len=6 off=2 b0=3");
      expect(text).toContain("p6 bufview is=1 ta=1 len=5 b0=4");
      expect(text).toContain("p6 buf_sab copy=10,40 sab=1,1 ab_sab=0 det=0/1 len=0");
      // PR 8: async contexts, callback scopes, async work, and threadsafe functions.
      expect(text).toContain("p8 make_cb val=11");
      expect(text).toContain("p8 tsfn_ctx match=1");
      expect(text).toContain("p8 tsfn_js ctx=9 val=77");
      expect(text).toContain("p8 work status=0 out=42");
      expect(text).toContain("p8 tsfn_fin");
      // PR 7: classes, prototypes, promises, instance data, cleanup hooks, v9/v10 helpers.
      expect(text).toContain("p7 class inst=1 not=0 nt=1/0 v=42 tag=77");
      expect(text).toContain("p7 proto a=9 null_proto=1");
      expect(text).toContain("p7 promise is=1 non=0");
      expect(text).toContain("p7 env idata=1 mem_delta=1024 fn=0(0) ext=hey,ok");
      expect(text).toContain("p7 resolved 42");
      expect(text).toContain("p7 rejected a");
    }
  });

  test("an addon's length-and-index loop over a compiled array stays linear", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const started = performance.now();
    const compiled = run(binary, [], { NAPI_MODE: "elements", NAPI_ADDON: addon });
    const elapsed = performance.now() - started;
    const oracle = nodeRun("elements", addon);
    expect(compiled.stderr).toBe("");
    expect(compiled.stdout).toContain("p10 sum=119995 read=40000 of 40000");
    expect(oracle.stdout).toContain("p10 sum=119995 read=40000 of 40000");
    // One read per element: 8000 reads of an 8000-element array is a few
    // milliseconds of work. A read that rebuilds the array per element makes
    // it 64 million element conversions, which cannot finish in this budget.
    expect(elapsed).toBeLessThan(20_000);
  }, 120_000);

  test("a constructor-registered addon loads", async () => {
    const addon = buildShared("legacy.c", "legacy");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "load", NAPI_ADDON: addon });
    const oracle = nodeRun("load", addon);
    expect(compiled.exitCode).toBe(0);
    const shape = (text: string) => text.replace(/v[\d.]+/g, "v<node>");
    expect(shape(compiled.stdout)).toBe(shape(oracle.stdout));
    expect(compiled.stdout).toContain("legacy init status=0 api>0=1");
  });

  test("a constructor-registered addon loads a second time", async () => {
    const addon = buildShared("legacy.c", "legacy");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "twice", NAPI_ADDON: addon });
    const oracle = nodeRun("twice", addon);
    expect(compiled.exitCode).toBe(0);
    const shape = (text: string) => text.replace(/v[\d.]+/g, "v<node>");
    // Node runs the registration's init again for the second load, with its
    // own exports object; the constructor does not run twice.
    expect(shape(compiled.stdout)).toBe(shape(oracle.stdout));
    expect(compiled.stdout).toContain("driver twice same_exports false");
    expect(compiled.stdout.match(/legacy init status=0 api>0=1/g)).toHaveLength(2);
  });

  test("a shared object with no registration is refused like Node", async () => {
    const addon = buildShared("empty.c", "empty");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "fail", NAPI_ADDON: addon });
    const oracle = nodeRun("fail", addon);
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).toBe(oracle.stdout);
    expect(compiled.stdout).toBe(
      "driver error ERR_DLOPEN_FAILED Module did not self-register: '<addon>'.\n",
    );
  });

  test("a fatal exception is not catchable by the JavaScript caller", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "fatal", NAPI_ADDON: addon });
    const oracle = nodeRun("fatal", addon);
    // Node's fatal path escapes a surrounding try/catch, reports the error
    // and exits with its uncaught code; the compiled program does the same.
    expect(compiled.exitCode).toBe(1);
    expect(oracle.exitCode).toBe(1);
    expect(compiled.stdout).not.toContain("driver caught");
    expect(oracle.stdout).not.toContain("driver caught");
    expect(compiled.stderr).toContain("fatal boom");
    expect(oracle.stderr).toContain("fatal boom");
  });

  test("flags 0 is the platform loader's error, as in Node", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "flags", NAPI_ADDON: addon });
    const oracle = nodeRun("flags", addon);
    expect(compiled.stdout).toBe(oracle.stdout);
    expect(compiled.stdout).toContain("ERR_DLOPEN_FAILED");
    expect(compiled.stdout).toContain("invalid mode for dlopen");
  });

  test("a module without exports throws Node's TypeError before loading", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "module", NAPI_ADDON: addon });
    const oracle = nodeRun("module", addon);
    expect(compiled.stdout).toBe(oracle.stdout);
    expect(compiled.stdout).toBe(
      "driver error TypeError Cannot convert undefined or null to object\n",
    );
  });

  test("a throwing filename getter stops the load before any addon entry point", async () => {
    const addon = buildShared("addon.c", "addon");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "filename", NAPI_ADDON: addon });
    const oracle = nodeRun("filename", addon);
    expect(compiled.exitCode).toBe(0);
    // The getter's own error is what the caller catches, and the shared object
    // was never opened: neither its constructor's marker nor any of its
    // initializer's output is there.
    expect(compiled.stdout).toBe("driver error Error filename getter threw\ndriver after\n");
    expect(compiled.stdout).not.toContain("addon opened");
    expect(compiled.stdout).not.toContain("versions ");
    // The oracle opens the object and runs the initializer first, then answers
    // the same error (see the difference this lane keeps).
    expect(oracle.stdout).toContain("addon opened");
    expect(oracle.stdout).toContain("versions ");
    expect(oracle.stdout.endsWith("driver error Error filename getter threw\ndriver after\n")).toBe(
      true,
    );
  });

  test("a throwing filename getter also keeps a constructor registration from running", async () => {
    const addon = buildShared("legacy.c", "legacy");
    const { binary } = await compiledDriver();
    const compiled = run(binary, [], { NAPI_MODE: "filename", NAPI_ADDON: addon });
    const oracle = nodeRun("filename", addon);
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).toBe("driver error Error filename getter threw\ndriver after\n");
    // The registration's own constructor never ran, so neither the marker it
    // prints nor the init it registers can be there.
    expect(compiled.stdout).not.toContain("legacy constructor");
    expect(compiled.stdout).not.toContain("legacy init");
    expect(oracle.stdout).toContain("legacy constructor");
    expect(oracle.stdout).toContain("legacy init");
  });

  test("concurrent first loads from several workers register once", async () => {
    const addon = buildShared("silent.c", "silent");
    const outDir = join(cacheRoot, "workers");
    mkdirSync(outDir, { recursive: true });
    const binary = join(outDir, "workers");
    const result = await compile(join(fixtureDir, "workers-main.ts"), {
      outPath: binary,
      outDir,
      sanitize,
      backend: "llvm",
    });
    expect(result.ok, JSON.stringify(result.diagnostics ?? [])).toBe(true);
    if (!result.ok) return;
    const compiled = run(binary, [], { NAPI_ADDON: addon });
    const oracle = run(process.execPath, [join(fixtureDir, "workers-main.ts")], {
      NAPI_ADDON: addon,
    });
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stdout).toBe(oracle.stdout);
    expect(compiled.stdout).toContain("workers loaded 4");
  });

  test("a worker's cleanup hook releases its unref'd threadsafe function", async () => {
    const addon = buildShared("hook-release.c", "hook-release");
    const outDir = join(cacheRoot, "hook-release");
    mkdirSync(outDir, { recursive: true });
    const binary = join(outDir, "hook-release");
    const result = await compile(join(fixtureDir, "hook-release-main.ts"), {
      outPath: binary,
      outDir,
      sanitize,
      backend: "llvm",
    });
    expect(result.ok, JSON.stringify(result.diagnostics ?? [])).toBe(true);
    if (!result.ok) return;
    // The worker exits at once: its env teardown runs the addon's cleanup
    // hook, which releases a threadsafe function the loop stop must not have
    // freed. Under the sanitizer that reuse is a process-killing report.
    const compiled = run(binary, [], { NAPI_ADDON: addon });
    expect(compiled.exitCode).toBe(0);
    expect(compiled.stderr).toBe("");
    expect(compiled.stdout).toBe("worker exited 0\n");
  });

  test("the addon unit is linked and exported only for addon programs", async () => {
    const { binary } = await compiledDriver();
    // The literal lives in scr_napi.c: a program that never loads an addon
    // links neither the unit nor its strings.
    expect(readFileSync(binary).includes("Module did not self-register")).toBe(true);
    const helloOut = join(cacheRoot, "hello");
    mkdirSync(helloOut, { recursive: true });
    const helloPath = join(helloOut, "hello.ts");
    writeFileSync(helloPath, 'console.log("hi");\n');
    const helloBinary = join(helloOut, "hello");
    const hello = await compile(helloPath, {
      outPath: helloBinary,
      outDir: helloOut,
      sanitize,
      backend: "llvm",
    });
    expect(hello.ok).toBe(true);
    expect(readFileSync(helloBinary).includes("Module did not self-register")).toBe(false);
  });
});
