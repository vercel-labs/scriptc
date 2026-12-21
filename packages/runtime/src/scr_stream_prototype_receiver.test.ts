import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const exec = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/* The shared readable prototype's methods run on the stream their receiver
 * holds. A receiver that holds none (the method borrowed onto another value
 * with call, or an object that never ran the stream constructor) has no
 * stream to run on, and Node answers a TypeError there: thrown by the method
 * itself, or, for [Symbol.asyncDispose], the rejection of the promise the
 * async function returns. The fixture binds each method's receiver itself, so
 * it reaches the dispatcher a compiled program reaches, plain and under
 * AddressSanitizer. */
test.skipIf(process.platform === "win32")(
  "a borrowed stream prototype method on a non-stream receiver answers Node's TypeError",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-stream-prototype-receiver-"));
    try {
      const bin = join(dir, "stream-prototype-receiver");
      await exec(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-Wall",
          "-Wextra",
          "-Wno-deprecated-declarations",
          "-pthread",
          ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
          ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
          ...[
            "scr_stream_prototype_receiver.test.c",
            "scr_stream.c",
            "scr_stream_ops.c",
            "scr_stream_defaults.c",
            "scr_symbol.c",
            "scr_events.c",
            "scr_events_emitter.c",
            "scr_async_dyn.c",
            "scr_assert.c",
            "scr_dyn_handle.c",
            "scr_readline.c",
            "scr_readline_tty.c",
            ...EXECUTABLE_RUNTIME_SOURCES,
          ].map((name) => join(import.meta.dirname, name)),
          ...(process.platform === "linux" ? ["-lm"] : []),
          "-o",
          bin,
        ],
        { maxBuffer: 64 << 20 },
      );
      const result = await exec(bin, [], {
        timeout: 60_000,
        env: {
          ...process.env,
          UBSAN_OPTIONS: "halt_on_error=1",
          ASAN_OPTIONS: "detect_leaks=0",
        },
      });
      expect(result.stdout).toBe(
        "a borrowed stream prototype method on a non-stream receiver answers Node's TypeError\n",
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
