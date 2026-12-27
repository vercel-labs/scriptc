import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// The fixture includes scr_dgram_dyn.c itself and links scr_dgram.c beside
// it, plus the checked-dynamic value units its lookups reach and the poller
// backends the dgram unit's loop hooks need.
const GATED_SOURCES = [
  "scr_dgram.c",
  "scr_js_value.c",
  "scr_js_object.c",
  "scr_dyn_handle.c",
  "scr_events_emitter.c",
];
const POLLER_BACKENDS = ["scr_loop_kqueue.c", "scr_loop_epoll.c", "scr_loop_wsapoll.c"];

let dir = "";
let bin = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-dgram-dyn-"));
  bin = join(dir, "dgram-dyn");
  const srcDir = import.meta.dirname;
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-Wno-deprecated-declarations",
    "-pthread",
    ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(srcDir, "scr_dgram_dyn.test.c"),
    ...[...EXECUTABLE_RUNTIME_SOURCES, ...GATED_SOURCES, ...POLLER_BACKENDS].map((name) =>
      join(srcDir, name),
    ),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("a dynamic dgram read and unknown-method error hold every byte", async () => {
  const result = await execFileAsync(bin);
  expect(result.stdout).toBe(
    "a dynamic method read matches the key's full length\n" +
      "an unknown method's TypeError holds the whole callee spelling\n",
  );
  expect(result.stderr).toBe("");
});
