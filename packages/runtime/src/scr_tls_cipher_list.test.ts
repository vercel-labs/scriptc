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
  "AES128-SHA:DEFAULT",
  "DEFAULT:DEFAULT",
  "HIGH:DEFAULT",
  "AES128-SHA:ALL",
  "ALL:AES128-SHA",
  "AES128-SHA:HIGH",
  "AES128-SHA:COMPLEMENTOFDEFAULT",
  "DEFAULTX",
  "DEFAULT!AES128-SHA",
  "DEFAULT@SECLEVEL=2",
  "DEFAULT@SECLEVEL=3",
  "DEFAULT!kRSA",
];

/* Strings OpenSSL refuses: a non-leading DEFAULT matches nothing, and a
 * malformed directive is an invalid command. */
const ERRORS: readonly (readonly [string, string])[] = [
  ["!AES128-SHA:DEFAULT", "ERR_SSL_NO_CIPHER_MATCH"],
  ["!DEFAULT", "ERR_SSL_NO_CIPHER_MATCH"],
  ["+DEFAULT", "ERR_SSL_NO_CIPHER_MATCH"],
  ["DEFAULT:!@SECLEVEL=5", "ERR_SSL_INVALID_COMMAND"],
  ["DEFAULT:@SECLEVEL=01", "ERR_SSL_INVALID_COMMAND"],
  ["DEFAULT:@SECLEVEL=10", "ERR_SSL_INVALID_COMMAND"],
  ["DEFAULT:@SECLEVEL=5x", "ERR_SSL_INVALID_COMMAND"],
  ["DEFAULT@SECLEVEL=01", "ERR_SSL_INVALID_COMMAND"],
  ["DEFAULT!@SECLEVEL=5", "ERR_SSL_INVALID_COMMAND"],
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
      for (const [bad, code] of ERRORS) {
        const { stdout } = await exec(bin, [bad]);
        expect(stdout.trim(), bad).toBe(`error ${code}`);
        // OpenSSL's own command refuses the same string.
        await expect(exec("openssl", ["ciphers", "-s", "-v", bad])).rejects.toBeTruthy();
      }
      const secLevel = await exec(bin, ["DEFAULT:AES128-SHA:@SECLEVEL=2"]);
      expect(secLevel.stdout.split("\n")[0]).toBe("level 2");
      /* The certificate and group policy an @SECLEVEL request installs:
       * OpenSSL's 80/112/128/192/256-bit floors map to RSA 1024/2048/3072/
       * 7680/15360, to the hashes whose digest meets the floor, and to the
       * named groups whose strength meets it. */
      const policies = [
        {
          level: 0,
          rsa: 0,
          sha1: 1,
          sha256: 1,
          sha384: 1,
          sha512: 1,
          x25519: 0,
          p256: 0,
          p384: 0,
          p521: 0,
          sigInstalled: 0,
          sig256: 1,
          sig384: 1,
          ed25519: 1,
          ed448: 1,
        },
        {
          level: 1,
          rsa: 1024,
          sha1: 0,
          sha256: 1,
          sha384: 1,
          sha512: 1,
          x25519: 0,
          p256: 0,
          p384: 0,
          p521: 0,
          sigInstalled: 0,
          sig256: 1,
          sig384: 1,
          ed25519: 1,
          ed448: 1,
        },
        {
          level: 2,
          rsa: 2048,
          sha1: 0,
          sha256: 1,
          sha384: 1,
          sha512: 1,
          x25519: 0,
          p256: 0,
          p384: 0,
          p521: 0,
          sigInstalled: 0,
          sig256: 1,
          sig384: 1,
          ed25519: 1,
          ed448: 1,
        },
        {
          level: 3,
          rsa: 3072,
          sha1: 0,
          sha256: 1,
          sha384: 1,
          sha512: 1,
          x25519: 1,
          p256: 1,
          p384: 1,
          p521: 1,
          sigInstalled: 0,
          sig256: 1,
          sig384: 1,
          ed25519: 1,
          ed448: 1,
        },
        {
          level: 4,
          rsa: 7680,
          sha1: 0,
          sha256: 0,
          sha384: 1,
          sha512: 1,
          x25519: 0,
          p256: 0,
          p384: 1,
          p521: 1,
          sigInstalled: 1,
          sig256: 0,
          sig384: 1,
          ed25519: 0,
          ed448: 1,
        },
        {
          level: 5,
          rsa: 15360,
          sha1: 0,
          sha256: 0,
          sha384: 0,
          sha512: 1,
          x25519: 0,
          p256: 0,
          p384: 0,
          p521: 1,
          sigInstalled: 1,
          sig256: 0,
          sig384: 0,
          ed25519: 0,
          ed448: 0,
        },
      ];
      for (const policy of policies) {
        const { stdout } = await exec(bin, ["--policy", String(policy.level)]);
        const value = (name: string): number =>
          Number(new RegExp(`^${name} (\\d+)$`, "m").exec(stdout)![1]);
        expect(value("rsa_min"), `level ${policy.level} rsa`).toBe(policy.rsa);
        for (const md of ["sha1", "sha256", "sha384", "sha512"] as const)
          expect(value(`md ${md}`), `level ${policy.level} ${md}`).toBe(policy[md]);
        for (const [group, key] of [
          ["x25519", "x25519"],
          ["secp256r1", "p256"],
          ["secp384r1", "p384"],
          ["secp521r1", "p521"],
        ] as const)
          expect(value(`group ${group}`), `level ${policy.level} ${group}`).toBe(policy[key]);
        /* OpenSSL's signature-algorithm floor: level 4 drops SHA-256 and
         * Ed25519 (128-bit) and keeps Ed448 (224-bit); level 5 keeps only
         * the 256-bit SHA-512 algorithms. */
        expect(value("sig installed"), `level ${policy.level} installed`).toBe(policy.sigInstalled);
        expect(value("sig rsa_pkcs1_sha256"), `level ${policy.level} sha256`).toBe(policy.sig256);
        expect(value("sig rsa_pkcs1_sha384"), `level ${policy.level} sha384`).toBe(policy.sig384);
        expect(value("sig ed25519"), `level ${policy.level} ed25519`).toBe(policy.ed25519);
        expect(value("sig ed448"), `level ${policy.level} ed448`).toBe(policy.ed448);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300_000,
);
