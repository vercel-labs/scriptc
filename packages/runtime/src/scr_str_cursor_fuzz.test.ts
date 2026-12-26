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
const linux = process.platform === "linux";

/* Random raw byte strings through charAt, slice, substring, indexOf,
 * lastIndexOf and negative-index reads, under AddressSanitizer with the
 * runtime's audit, whose cursor assert fails a walk whose unit count falls
 * behind its bytes. A read past the buffer fails the run. */
test.skipIf(process.platform === "win32")(
  "random raw byte strings through the UTF-8 consumers stay in bounds",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-fuzz-"));
    try {
      const bin = join(dir, "str-fuzz");
      await exec(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-g",
          "-D_GNU_SOURCE",
          "-DSCR_RC_AUDIT",
          "-fsanitize=address",
          "-I",
          runtime,
          "-o",
          bin,
          join(runtime, "scr_str_cursor_fuzz.test.c"),
          join(runtime, "scr_str_cp.c"),
          ...EXECUTABLE_RUNTIME_SOURCES.map((s) => join(runtime, s)),
          "-lm",
          ...(linux ? ["-lunwind"] : []),
        ],
        { timeout: 600_000 },
      );
      const { stdout: symbols } = await exec("nm", [bin]);
      expect((symbols.match(/__asan/g) ?? []).length).toBeGreaterThan(0);
      const { stderr: crash } = await exec(bin, [], {
        timeout: 900_000,
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0", SCR_FUZZ_ITERS: "2000000" },
      }).catch((error: { stderr?: string; stdout?: string }) => ({
        stderr: `${error.stderr ?? ""}${error.stdout ?? ""}`,
      }));
      expect(crash).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  900_000,
);
