import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));

/* tracing channels against Node's answers: traceCallback's callback lookup
 * runs the index rules of Array.prototype.at (NaN is 0, 1.5 truncates to 1,
 * -1.5 counts from the end, an out-of-range integer or an infinity misses
 * and raises ERR_INVALID_ARG_TYPE), and the "Received" tail of that error
 * names a bigint's type — however many digits it has — and cuts a long
 * string to 25 UTF-16 units plus "..." without losing its embedded NUL or
 * the half of an astral character the cut selected. The build carries ASan,
 * UBSan and the RC audit, so a position cast straight to size_t is a failure
 * here. */
test.skipIf(process.platform === "win32")(
  "traceCallback's callback lookup and its argument errors follow Node",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-dc-"));
    try {
      const bin = join(dir, "dc-arguments");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-fsanitize=address,undefined",
        "-DSCR_RC_AUDIT",
        "-D_GNU_SOURCE",
        "-I",
        runtime,
        join(runtime, "scr_dc.test.c"),
        join(runtime, "scr_dc.c"),
        join(runtime, "scr_async_dyn.c"),
        join(runtime, "scr_events.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        "-lm",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], {
        env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
      });
      expect(result.stdout).toBe(
        [
          "subscribed: ok",
          "NaN: 1",
          "NaN position: ok",
          "1.5: 5",
          "1.5 position: ok",
          "-1.5: 6",
          "-1.5 position: ok",
          "-1: 7",
          "-1 position: ok",
          "lookup missed: ok",
          '-100: TypeError ERR_INVALID_ARG_TYPE The "callback" argument must be of type function. Received undefined',
          "lookup missed: ok",
          '-Infinity: TypeError ERR_INVALID_ARG_TYPE The "callback" argument must be of type function. Received undefined',
          "lookup missed: ok",
          'Infinity: TypeError ERR_INVALID_ARG_TYPE The "callback" argument must be of type function. Received undefined',
          "bigint channel refused: ok",
          'bigint channel: TypeError ERR_INVALID_ARG_TYPE The "channel" argument must be one of type string or symbol. Received type bigint (1n)',
          "51-digit bigint refused: ok",
          '51-digit bigint channel: TypeError ERR_INVALID_ARG_TYPE The "channel" argument must be one of type string or symbol. Received type bigint (123456789012345678901234567890123456789012345678901n)',
          "wide bigint refused: ok",
          `241-digit bigint channel: TypeError ERR_INVALID_ARG_TYPE The "channel" argument must be one of type string or symbol. Received type bigint (${"1".repeat(241)}n)`,
          "wide bigint refused: ok",
          `300-digit bigint channel: TypeError ERR_INVALID_ARG_TYPE The "channel" argument must be one of type string or symbol. Received type bigint (${"1".repeat(300)}n)`,
          'plain object subscription: TypeError ERR_INVALID_ARG_TYPE The "subscription" argument must be of type function. Received an instance of Object',
          "long ascii subscription: TypeError ERR_INVALID_ARG_TYPE The \"subscription\" argument must be of type function. Received type string ('xxxxxxxxxxxxxxxxxxxxxxxxx...')",
          "long utf8 subscription: TypeError ERR_INVALID_ARG_TYPE The \"subscription\" argument must be of type function. Received type string ('ééééééééééééééééééééééééé...')",
          "28-unit subscription: TypeError ERR_INVALID_ARG_TYPE The \"subscription\" argument must be of type function. Received type string ('yyyyyyyyyyyyyyyyyyyyyyyyyyyy')",
          "NUL subscription: TypeError ERR_INVALID_ARG_TYPE The \"subscription\" argument must be of type function. Received type string ('a\u0000b')",
          "split astral subscription: ok",
          "long split astral subscription: ok",
          "28-unit astral subscription: ok",
          "29-unit astral subscription: ok",
          "1 MiB utf8 subscription: ok",
          "typed arguments: 2 7",
          "typed arguments: ok",
          "diagnostics channel argument checks passed",
        ].join("\n") + "\n",
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300000,
);
