import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

// The hosted (Node island) build of the async unit, exercised against a stub
// bridge: a promise release must record its destroy id and leave the schedule
// to the runtime's dispatch pass, never reach Node's process.nextTick from the
// release, and drain with only an idle referenced handle and no timer.
const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let dir = "";
let bin = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-async-hosted-"));
  bin = join(dir, "async-hosted");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-Wno-deprecated-declarations",
    "-pthread",
    "-DSCR_NODE_ISLANDS",
    ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(import.meta.dirname, "scr_async_hosted.test.c"),
    join(import.meta.dirname, "scr_async_dyn.c"),
    // The process-listener introspection the async unit answers through
    // (process.listeners and friends): the events unit's registries.
    join(import.meta.dirname, "scr_events.c"),
    ...(process.platform === "win32"
      ? []
      : [
          join(import.meta.dirname, "scr_net.c"),
          join(import.meta.dirname, "scr_dyn_handle.c"),
          join(import.meta.dirname, "scr_stream_defaults.c"),
          join(
            import.meta.dirname,
            process.platform === "darwin" ? "scr_loop_kqueue.c" : "scr_loop_epoll.c",
          ),
        ]),
    ...EXECUTABLE_RUNTIME_SOURCES.filter((name) => name !== "scr_async.c").map((name) =>
      join(import.meta.dirname, name),
    ),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

function withoutContextWarning(stderr: string): string {
  return stderr.replace(
    /^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext.*\n/gm,
    "",
  );
}

test("a hosted promise destroy waits for a dispatch and drains without timers", async () => {
  const result = await execFileAsync(bin);
  expect(result.stdout).toBe(
    "a tick migrated at exit releases its store\n" +
      "a hosted promise destroy waits for a dispatch\n" +
      "hosted promise destroys share one drain\n" +
      "an idle handle's destroy drains without timers\n" +
      "a hosted tick fires its hooks and frees its ids\n" +
      "a hosted tick keeps its captured store through before and after\n",
  );
  expect(withoutContextWarning(result.stderr)).toBe("");
});
