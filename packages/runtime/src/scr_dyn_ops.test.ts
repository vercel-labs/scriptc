import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* A Worker can publish the consumer table while the parent (or another
 * worker) reads it. The pointer is a release store and acquire loads, so
 * ThreadSanitizer must agree the access is ordered; the plain lane runs the
 * same program as a smoke test. */
const lanes = [
  { name: "plain", flags: [], run: process.platform !== "win32" },
  { name: "thread", flags: ["-fsanitize=thread"], run: process.platform === "linux" },
];

for (const lane of lanes)
  test.skipIf(!lane.run)(`the consumer table publication is race-free (${lane.name})`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-dyn-ops-"));
    try {
      const bin = join(dir, "dyn-ops");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-g",
        "-pthread",
        ...lane.flags,
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        join(import.meta.dirname, "scr_dyn_ops.test.c"),
        "-o",
        bin,
      ]);
      const { stdout } = await exec(bin);
      expect(stdout.trim()).toBe("released 1");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
