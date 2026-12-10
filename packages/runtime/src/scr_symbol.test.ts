import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const exec = promisify(execFile);

/* DisposableStack's handle answers Symbol.toStringTag with the class name.
 * The tag is a new string on every read, so the read must hand the caller
 * the only reference to it: the fixture asserts the string's own count and,
 * under the reference-count audit, that a thousand reads leave the live
 * string count where they found it. A read that keeps a reference for
 * itself grows the count and fails the fixture, as a leaked string per tag
 * read does. */
test.skipIf(process.platform === "win32")(
  "DisposableStack symbol reads own the references they return",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-symbol-"));
    try {
      const bin = join(dir, "symbol");
      await exec(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-fsanitize=address",
          "-DSCR_RC_AUDIT",
          ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
          ...[
            "scr_symbol.test.c",
            "scr_symbol.c",
            "scr_assert.c",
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
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
      });
      expect(result.stdout).toBe("disposable stack symbols: one reference per tag read\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
