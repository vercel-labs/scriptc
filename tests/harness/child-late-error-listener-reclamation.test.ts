/* A late 'error' listener registered after the child's terminal event must
 * not be retained. The dynamic adapter retains the ChildProcess, which makes
 * a child, listener, child cycle, and native children are refcounted and
 * untraced, so a kept registration leaks the whole graph. This runs the
 * fixture with LeakSanitizer on: the pre-fix runtime reports the cycle at
 * exit and the post-fix one exits clean. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const program = "tests/fixtures/child-late-error-listener-reclamation/main.ts";

describe.skipIf(!sanitize || process.platform !== "linux")(
  "a late error listener after a child's terminal event",
  () => {
    test(program, { timeout: 300_000 }, async () => {
      const file = join(repoRoot, program);
      const key = createHash("sha256")
        .update(file)
        .update(readFileSync(file))
        .update("san-leak")
        .digest("hex")
        .slice(0, 16);
      const outDir = join(cacheDir, `child-late-error-listener-${key}`);
      mkdirSync(outDir, { recursive: true });
      const result = await compile(file, {
        outPath: join(outDir, "program"),
        outDir,
        sanitize: true,
        backend: "llvm",
      });
      if (!result.ok) {
        throw new Error(
          "program failed to compile:\n" +
            result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
        );
      }
      // Leak detection stays on: a retained child is reported at exit.
      const run = await execFileAsync(result.binaryPath, [], {
        env: { ...process.env, ASAN_OPTIONS: "detect_leaks=1" },
        maxBuffer: 16 * 1024 * 1024,
      }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error);
      expect(run.stderr).toBe("");
      expect("code" in run ? run.code : 0).toBe(0);
      const expected = await execFileAsync(
        process.execPath,
        ["--no-warnings", "--experimental-strip-types", file],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      expect(run.stdout).toBe(expected.stdout);
    });
  },
);
