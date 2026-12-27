import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const exec = promisify(execFile);

// The constructor validates options.argv and reads the resourceLimits
// members before it starts the thread, so the checks only need the worker
// event unit (the constructor and its mailbox) and the units it links: the
// emitter the Worker handle carries, the symbol unit its SHARE_ENV test
// compares, the handle-property hooks its options read through, the
// dyn-invoke unit that calls a getter, and the assert operators the symbol
// unit references. The entry the thread runs is this test's own
// sc_worker_entry.
const sources = [
  "scr_worker_limits.test.c",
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
  // The proxy case builds a Proxy, so the fixture links the unit a program
  // that can create one links and installs its table (scr_dyn_proxy_ops.h).
  "scr_dyn_proxy_ops.c",
];

// The sanitizer build (ASan + UBSan + the RC audit) makes a released dyn node
// a real free, so a limits read that keeps a value past its return fails the
// zero-live-heap audit at exit. The run checks the covered cases; it is not a
// memory-safety proof.
test.skipIf(process.platform === "win32")(
  "Worker options name argv's type error and read resourceLimits members as property gets",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-worker-limits-"));
    try {
      const bin = join(dir, "worker-limits");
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
      expect(result.stdout).toBe("worker options validation checks passed\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
