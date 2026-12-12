/* http2.connect with an out-of-range port in the authority: the runtime
 * parses the authority itself, so both the cleartext and the TLS authority
 * throw a catchable error and the process keeps running, matching Node's
 * URL parser. Differential against the Node oracle. Needs a native
 * toolchain. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const entry = join(repoRoot, "tests/fixtures/http2-out-of-range-port-dial/main.ts");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/http2-out-of-range-port-dial");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

describe("http2 authority with an out-of-range port", () => {
  test("an out-of-range authority port throws catchably", async () => {
    mkdirSync(outDir, { recursive: true });
    const result = await compile(entry, { outPath: join(outDir, "dial"), outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const expected = await execFileAsync(
      process.execPath,
      ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", entry],
      { encoding: "utf8", timeout: 60_000 },
    );
    const { stdout } = await execFileAsync(result.binaryPath, [], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(stdout).toBe(expected.stdout);
    expect(stdout).toBe("h2 ERR_INVALID_URL\nh2s ERR_INVALID_URL\nsurvived\n");
  }, 900_000);
});
