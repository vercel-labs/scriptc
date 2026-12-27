import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const exec = promisify(execFile);

// The sanitizer build turns a stale argument length into a heap-buffer-overflow
// when process.argv decodes a short entry with the length of a longer one that
// was taken out of argv before it.
test.skipIf(process.platform === "win32")(
  "argv compaction in a Worker shifts argument lengths with the entries",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-worker-argv-lengths-"));
    try {
      const bin = join(dir, "worker-argv-lengths");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-pthread",
        "-DSCR_WORKERS",
        "-DSCR_RC_AUDIT",
        "-fsanitize=address,undefined",
        "-Wno-deprecated-declarations",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        ...[
          "scr_worker_argv_lengths.test.c",
          "scr_worker.c",
          "scr_mailbox.c",
          "scr_message.c",
          "scr_async_dyn.c",
          // scr_async_dyn.c reaches the process event registries of the optional events unit
          // and the assert operators.
          "scr_events.c",
          "scr_assert.c",
          ...EXECUTABLE_RUNTIME_SOURCES,
        ].map((name) => join(import.meta.dirname, name)),
        ...(process.platform === "linux" ? ["-lm"] : []),
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], {
        timeout: 10000,
        env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
      });
      expect(result.stdout).toBe("worker argv compaction keeps argument lengths aligned\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
