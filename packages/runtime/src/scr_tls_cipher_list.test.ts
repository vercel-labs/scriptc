import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const mbedtlsInclude = join(repoRoot, "packages/runtime/vendor/mbedtls/include");
const quickjsInclude = join(repoRoot, "packages/runtime/vendor/quickjs-ng");

function has(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* Strings where the first rule selects a cipher set, so OpenSSL's own
 * `ciphers` command and the option parser agree on the starting list: a
 * DEFAULT/HIGH/ALL rule or explicit suites. The order and membership the
 * parser reports must equal `openssl ciphers -v`, restricted to the suites
 * this engine implements. */
const STRINGS = [
  "AES128-SHA",
  "AES256-SHA:AES128-SHA",
  "AES256-SHA:AES128-SHA:+AES256-SHA",
  "AES128-SHA:-AES128-SHA:AES128-SHA",
  "DEFAULT",
  "HIGH",
  "DEFAULT:!AES128-SHA",
  "DEFAULT:!AES128-SHA:AES256-SHA:AES128-SHA",
  "DEFAULT:-AES128-SHA:AES128-SHA",
  "DEFAULT:-AES128-SHA:kRSA",
  "DEFAULT:+AES256-SHA",
  "DEFAULT:@STRENGTH",
  "DEFAULT:!SHA1:@STRENGTH",
  "DEFAULT:!kRSA:AES256-SHA",
  "DEFAULT:AES256-SHA:AES128-SHA:+AES256-SHA",
  "AES128-SHA:@SECLEVEL=2",
  "AES128-SHA:@SECLEVEL=3",
  "ECDHE-RSA-AES256-GCM-SHA384:@SECLEVEL=3",
  "ECDHE-RSA-AES256-GCM-SHA384:@SECLEVEL=4",
  "ECDHE-RSA-AES128-GCM-SHA256:@SECLEVEL=4",
  "DEFAULT:@SECLEVEL=3",
  "DEFAULT:@SECLEVEL=4",
  "DEFAULT:@SECLEVEL=5",
];

test.skipIf(
  process.platform !== "linux" ||
    process.arch !== "x64" ||
    !has("zig", ["version"]) ||
    !has("openssl", ["ciphers", "DEFAULT"]),
)(
  "the cipher list follows OpenSSL's order, exclusions and directives",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-tls-ciphers-"));
    const bin = join(dir, "cipher-list");
    try {
      await exec("zig", [
        "cc",
        "-std=c11",
        "-O1",
        "-D_GNU_SOURCE",
        "-ffunction-sections",
        "-fdata-sections",
        "-Wl,--gc-sections",
        "-I",
        join(runtime, ".."),
        "-I",
        mbedtlsInclude,
        "-I",
        quickjsInclude,
        join(runtime, "scr_tls_cipher_list.test.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        join(runtime, "scr_tls.c"),
        "-lm",
        "-lunwind",
        "-o",
        bin,
      ]);
      for (const ciphers of STRINGS) {
        const { stdout } = await exec(bin, [ciphers]);
        const lines = stdout.trim().split("\n");
        const level = Number(/^level (-?\d+)$/.exec(lines[0]!)?.[1]);
        expect(level, `${ciphers}: ${stdout}`).toBeGreaterThanOrEqual(-1);
        const parsed = lines.slice(1);
        const { stdout: openSsl } = await exec("openssl", ["ciphers", "-s", "-v", ciphers]);
        const known = new Set(parsed);
        const expected = openSsl
          .split("\n")
          .map((line) => line.trim().split(/\s+/)[0]!)
          .filter((name) => known.has(name));
        expect(parsed, ciphers).toEqual(expected);
      }
      for (const bad of ["DEFAULT:@SECLEVEL=9", "DEFAULT:@FOO", "DEFAULT:@SECLEVEL=x"]) {
        const { stdout } = await exec(bin, [bad]);
        expect(stdout.trim(), bad).toBe("error ERR_SSL_INVALID_COMMAND");
      }
      const secLevel = await exec(bin, ["DEFAULT:AES128-SHA:@SECLEVEL=2"]);
      expect(secLevel.stdout.split("\n")[0]).toBe("level 2");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300_000,
);
