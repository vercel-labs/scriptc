import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const exec = promisify(execFile);

// The constructor converts options.argv before it starts the thread, so the
// checks only need the worker event unit (the constructor and its mailbox)
// and the units it links: the emitter the Worker handle carries, the symbol
// unit its SHARE_ENV test compares, the handle-property hooks its options
// read through, the dyn-invoke unit that calls a toString, and the assert
// operators the symbol unit references. The entry the thread runs is this
// test's own sc_worker_entry.
const sources = [
  "scr_worker_argv.test.c",
  "scr_worker.c",
  "scr_worker_events.c",
  "scr_mailbox.c",
  "scr_message.c",
  "scr_events.c",
  "scr_events_emitter.c",
  "scr_symbol.c",
  "scr_dyn_handle.c",
  "scr_dyn_invoke.c",
  "scr_async_dyn.c",
  "scr_assert.c",
];

// The sanitizer build (ASan + UBSan + the RC audit) makes a released dyn node
// a real free, so a conversion that reads the array after its callback
// released it faults there, and one that keeps the array or an element alive
// past its return fails the zero-live-heap audit. The run checks the covered
// cases; it is not a memory-safety proof.
test.skipIf(process.platform === "win32")(
  "Worker options.argv conversion holds the array across an entry's toString",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-worker-argv-"));
    try {
      const bin = join(dir, "worker-argv");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-pthread",
        "-DSCR_WORKERS",
        "-DSCR_RC_AUDIT",
        "-fsanitize=address,undefined",
        "-Wno-deprecated-declarations",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        ...sources.map((name) => join(import.meta.dirname, name)),
        ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
        ...(process.platform === "linux" ? ["-lm"] : []),
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], {
        timeout: 10000,
        env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
      });
      expect(result.stdout).toBe("worker argv conversion checks passed\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
