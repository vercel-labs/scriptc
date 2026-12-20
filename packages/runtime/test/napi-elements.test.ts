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

// The host's C contract over a record's elements, compiled from source: the
// value kinds an addon reads and the storage each one is read from. scr_napi.c
// is part of the test file (it opens an env and builds a record capsule), so
// it is not linked a second time.
const NAPI_UNITS = [
  "scr_symbol.c",
  "scr_js_wrapper.c",
  "scr_dyn_invoke.c",
  "scr_assert.c",
  "scr_async_dyn.c",
  "scr_events.c",
];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-napi-elements-"));
  bin = join(dir, "napi-elements");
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
    join(testDir, "test_napi_elements.c"),
    ...[...EXECUTABLE_RUNTIME_SOURCES, ...NAPI_UNITS].map((name) => join(srcDir, name)),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("an element read of a record answers the field at that index", async () => {
  const { stdout, stderr } = await execFileAsync(bin, []);
  expect(stdout).toMatch(/^(\d+)\/\1 checks passed\n$/);
  expect(stderr).toBe("");
});
