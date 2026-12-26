import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");

let dir = "";
let bin = "";

// The host's C contract, compiled from source because the harness test that
// exercises it through an addon needs the LLVM helper. scr_napi.c is part of
// the test file (it opens an env and reads the observer lists), so it is not
// linked a second time. The units after it are the ones the host answers
// through: a Node-API program links them, and the JavaScript object model
// build is the one the napi feature selects.
const NAPI_UNITS = [
  "scr_symbol.c",
  "scr_js_wrapper.c",
  "scr_dyn_invoke.c",
  "scr_assert.c",
  "scr_async_dyn.c",
  "scr_events.c",
];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-napi-"));
  bin = join(dir, "napi");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-DSCR_JS_OBJECT_MODEL",
    "-pthread",
    ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : ["-DSCR_RC_AUDIT"]),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    "-I",
    srcDir,
    join(testDir, "test_napi.c"),
    ...[...EXECUTABLE_RUNTIME_SOURCES, ...NAPI_UNITS].map((name) => join(srcDir, name)),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("an element read answers the index the array's prototype holds", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["reads"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a compaction fits the wrap index to the records that remain", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["compact"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a collection clears the Node-API state the freed objects held", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["disposal"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a compiled array still answers its elements after an event hook is installed", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["events"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a type tag is found by the address of the object it tagged", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["tags"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a weak reference answers NULL while its object's finalizer runs", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["nested"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a call that cannot grow the handle scope reports a failure", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["growth"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a weak reference to a primitive answers nothing at version 10", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["weak"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a wrap on an array buffer follows the storage, not the box", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["bufferwrap"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a value queued at the destruction limit answers no weak reference", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["chain"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a compiled array answers keyed and named reads without rebuilding", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["properties"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a doomed set clears every weak reference before any finalizer runs", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["peerref"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("every weak reference to a freed target answers nothing", async () => {
  // Three weak references file under one target. The clear hook walks that
  // target's chain, so a walk that stopped at the head would leave the older
  // references pointing at freed memory: the check counts the visits and reads
  // each reference after the target is gone.
  const { stdout, stderr } = await execFileAsync(bin, ["weakchain"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("deleting a buffer wrap's reference leaves its storage a safe record", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["refwrap"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a wrap's reference is deleted after its box is gone without touching the storage", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["wraprefgone"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a finalizer added without a reference leaves the object's bucket on disposal", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["finbucket"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("a batch teardown finds each object's tag and finalizer by its identity", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["batch"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("clearing a batch of weak references visits each reference once", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["weakbatch"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("removing the wraps of one storage leaves its chain whole", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["sharedunwrap"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});

test("teardown frees the storage and bytes identity tables", async () => {
  const { stdout, stderr } = await execFileAsync(bin, ["teardown"]);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});
