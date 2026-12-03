/* A signal listener that lives in the island and throws a primitive string:
 * every emit converts the caught value into the bridge's out-value scratch.
 * Before the emit owned a scratch scope, that deque kept one string per
 * throw (~18 MB of RSS at 50000 throws, ~55 MB at 200000); with the scope
 * the previous value is released as the next emit starts. Needs a libnode
 * pack (SCRIPTC_LIBNODE). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";
import { libnodePack } from "./libnode.js";

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/corpus/ni-signal-listener-primitive-throws/main.mjs");
const pack = libnodePack();
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/* AddressSanitizer keeps freed allocations in its quarantine, so RSS counts
 * memory the program has already released. This check is about memory the
 * program still holds, so the sanitized run turns the quarantine off and
 * keeps the other ASan options (CI sets detect_leaks=0). */
function asanOptionsWithoutQuarantine(configured: string | undefined): string {
  const options = (configured ?? "")
    .split(":")
    .filter((option) => option.length > 0 && !option.startsWith("quarantine_size_mb="));
  options.push("quarantine_size_mb=0");
  return options.join(":");
}

test.skipIf(pack === null)(
  "a signal listener that throws a string does not grow the bridge scratch",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-ni-signal-scratch-"));
    try {
      const built = await compile(entry, {
        backend: "llvm",
        libnode: pack!,
        sanitize,
        optimization: "dev",
        outDir: dir,
        outPath: join(dir, "program"),
      });
      if (!built.ok)
        throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      const run = spawnSync(built.binaryPath, ["200000", "rss"], {
        cwd: join(root, "tests/corpus/ni-signal-listener-primitive-throws"),
        encoding: "utf8",
        timeout: 240_000,
        ...(sanitize
          ? {
              env: {
                ...process.env,
                ASAN_OPTIONS: asanOptionsWithoutQuarantine(process.env["ASAN_OPTIONS"]),
              },
            }
          : {}),
      });
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      // RSS can also fall below the starting value, so the delta may be
      // negative; the bound still applies to growth.
      const match = /caught (\d+) rssDeltaMB (-?\d+)/.exec(run.stdout);
      expect(match).not.toBeNull();
      expect(Number(match![1])).toBe(200_000);
      // The unfixed scratch grew to ~55 MB at this count.
      expect(Number(match![2])).toBeLessThan(24);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  600_000,
);
