import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const vendorDir = join(testDir, "../vendor");
const bin = join(testDir, "build", "test_sqlite_option_getter_abort");

/* The constructor and the registration entry points read option members
 * through the object model, so the fixture links the units the runtime pack's
 * base list names plus the vendored SQLite amalgamation the database surface
 * builds on. Function sections and --gc-sections keep the units a case never
 * calls out of the link. The amalgamation dominates the build, so it compiles
 * unoptimized: these cases check behavior, not code generation. */
const SOURCES = [
  "scr_context.c",
  "scr_shared.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_grapheme.c",
  "scr_array.c",
  "scr_bytes.c",
  "scr_bytes_io.c",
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
  "scr_dyn_proxy_ops.c",
  "scr_node_builtin.c",
  "scr_async.c",
  "scr_async_dyn.c",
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
  "scr_dyn_handle.c",
  "scr_dyn_invoke.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
  "scr_sqlite.c",
].map((f) => join(srcDir, f));

/* Node's deps/sqlite/sqlite.gyp defines, as packages/runtime-pack-common
 * builds the same amalgamation for the runtime packs. */
const SQLITE_DEFINES = [
  "SQLITE_DEFAULT_MEMSTATUS=0",
  "SQLITE_ENABLE_COLUMN_METADATA",
  "SQLITE_ENABLE_DBSTAT_VTAB",
  "SQLITE_ENABLE_FTS3",
  "SQLITE_ENABLE_FTS3_PARENTHESIS",
  "SQLITE_ENABLE_FTS5",
  "SQLITE_ENABLE_GEOPOLY",
  "SQLITE_ENABLE_MATH_FUNCTIONS",
  "SQLITE_ENABLE_PERCENTILE",
  "SQLITE_ENABLE_PREUPDATE_HOOK",
  "SQLITE_ENABLE_RBU",
  "SQLITE_ENABLE_RTREE",
  "SQLITE_ENABLE_SESSION",
].map((define) => `-D${define}`);

beforeAll(async () => {
  if (process.platform !== "linux") return;
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [
      join(testDir, "test_sqlite_option_getter_abort.c"),
      ...SOURCES,
      join(vendorDir, "sqlite", "sqlite3.c"),
    ],
    flags: [
      "-std=c11",
      "-O0",
      "-Wall",
      "-Wextra",
      "-ffunction-sections",
      "-fdata-sections",
      "-D_GNU_SOURCE",
      "-DSCR_WORKERS",
      "-pthread",
      "-I",
      srcDir,
      "-I",
      join(vendorDir, "sqlite"),
      "-Wno-deprecated-declarations",
      "-Wl,--gc-sections",
      ...SQLITE_DEFINES,
    ],
    libraries: ["-lm", "-lpthread"],
  });
});

test.runIf(process.platform === "linux")(
  "a throwing option getter ends the call and the connection never opens",
  async () => {
    const { stdout } = await execFileAsync(bin);
    expect(stdout.trim().split("\n")).toEqual([
      // OPEN_THREW ends construction at the first read: readOnly is never
      // read and no connection opens.
      "constructor open-throw db=none threw=1 type=Error message=OPEN_THREW reads=open",
      // A present non-boolean still answers ERR_INVALID_ARG_TYPE in Node's
      // order, and the option after it is not read.
      'constructor readOnly non-boolean db=none threw=1 type=TypeError message=The "options.readOnly" argument must be a boolean. reads=readOnly',
      // A throw on a later option stops there too: no option after it is
      // read and the connection never opens.
      "constructor late-throw db=none threw=1 type=Error message=FK_THREW reads=readOnly,enableForeignKeyConstraints",
      // An options Proxy whose get trap throws ends construction the same
      // way, at its first read.
      "constructor proxy-throw db=none threw=1 type=Error message=PROXY_THREW reads=open",
      // Node reads timeout right after allowExtension, so a throwing timeout
      // leaves the later readBigInts getter untouched.
      "constructor timeout-throw db=none threw=1 type=Error message=TIMEOUT_THREW reads=timeout",
      // function() propagates the getter's own error and registers nothing.
      "function deterministic-throw answer=none threw=1 type=Error message=DET_THREW reads=deterministic",
      // aggregate() behaves the same way for its boolean options.
      "aggregate option-throw answer=none threw=1 type=Error message=AGG_THREW reads=useBigIntArguments",
      // A throwing start ends aggregate() at the first member: step and
      // inverse are never read.
      "aggregate start-throw answer=none threw=1 type=Error message=START_THREW reads=start",
      // A throwing result ends the read after start and step, before the
      // boolean options and inverse.
      "aggregate result-throw answer=none threw=1 type=Error message=RESULT_THREW reads=start,step,result",
      // prepare() stops at a throwing returnArrays getter and prepares no
      // statement.
      "prepare returnArrays-throw answer=none threw=1 type=Error message=PREP_THREW reads=returnArrays",
      // createSession() stops at a throwing table getter before reading db.
      "createSession table-throw answer=none threw=1 type=Error message=SESSION_THREW reads=table",
      // backup() stops at a throwing rate getter before reading source.
      "backup rate-throw answer=none threw=1 type=Error message=RATE_THREW reads=rate",
      // applyChangeset() stops at a throwing onConflict getter before
      // reading filter.
      "applyChangeset onConflict-throw answer=none threw=1 type=Error message=APPLY_THREW reads=onConflict",
      "sqlite option getter abort checks passed",
    ]);
  },
);
