import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  EXECUTABLE_RUNTIME_SOURCES,
  executableSectionEliminationFlags,
} from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const elimination = executableSectionEliminationFlags(process.platform);

// The fixture includes scr_fsp_async.c itself, so the stat call it stats from
// several threads is the shipped one; the executable lane's units link beside
// it. statx answers as missing only on Linux, where the fallback flag exists.
test.skipIf(process.platform !== "linux")(
  "stat jobs that find statx missing fall back to the classic call without a race",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-fsp-statx-"));
    try {
      const bin = join(dir, "fsp-statx");
      await execFileAsync("clang", [
        "-std=c11",
        "-O1",
        "-g",
        "-Wall",
        "-Wextra",
        "-Wno-deprecated-declarations",
        "-pthread",
        "-D_GNU_SOURCE",
        // The executable lane drops the runtime functions a program cannot
        // reach, so the fixture links only what its own calls pull in.
        ...elimination.compile,
        "-fsanitize=thread",
        join(import.meta.dirname, "scr_fsp_async.test.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
        ...elimination.link,
        "-lm",
        "-o",
        bin,
      ]);
      const result = await execFileAsync(bin, [], {
        timeout: 60000,
        env: { ...process.env, TSAN_OPTIONS: "halt_on_error=1" },
      });
      expect(result.stdout).toBe("fs stat jobs fall back to the classic call without a race\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "readFile buffer growth caps at 2 GiB without wrapping and rejects with ERR_FS_FILE_TOO_LARGE",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-fsp-growth-"));
    try {
      const bin = join(dir, "fsp-growth");
      await execFileAsync("clang", [
        "-std=c11",
        "-O0",
        "-g",
        "-Wall",
        "-Wextra",
        "-Wno-deprecated-declarations",
        "-pthread",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        ...elimination.compile,
        "-fsanitize=address,undefined",
        join(import.meta.dirname, "scr_fsp_read_growth.test.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
        ...elimination.link,
        "-lm",
        "-o",
        bin,
      ]);
      const result = await execFileAsync(bin, [], { timeout: 60000 });
      expect(result.stdout).toBe("fs read growth bounds ok\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
