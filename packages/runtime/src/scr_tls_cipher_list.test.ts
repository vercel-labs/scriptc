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
  /* A '+' inside a rule is OpenSSL's intersection of its components. */
  "HIGH:!kRSA+AES",
  "DEFAULT:!kRSA+AES",
  "HIGH:!AES+kRSA",
  "HIGH:!aNULL+AES",
  "HIGH:!kRSA+AES+SHA1",
  "HIGH:!kRSA+AES+AES128",
  "HIGH:!aRSA+AES",
  "DEFAULT:!kRSA+AESGCM",
  "DEFAULT:!HIGH+AES",
  "DEFAULT:!ECDSA+AES",
  "DEFAULT:!kRSA+BOGUS",
  "kRSA+AES",
  "AES+SHA1",
  "HIGH:-kRSA+AES:AES128-SHA",
  "HIGH:+kRSA+AES",
  "AES+AES128-SHA",
  /* The operands' masks are intersected, not their suite sets: a name that
   * narrows an attribute no suite here carries adds nothing locally, and a
   * rule whose operands share no attribute is abandoned whole, suffix and
   * trailing operands included. */
  "kDHE+AES",
  "AES128-SHA:kDHE+AES",
  "AES128-SHA:!AES+ECDHE",
  "AES128-SHA:!AES+DEFAULT+",
  "AES128-SHA:!AES+CHACHA20+",
  /* '-' deactivates and moves a suite to the front, where a later addition
   * appends it first: the previously active suites keep their lead. */
  "AES128-SHA:AES256-SHA:-AES+SHA1:AES+SHA1",
  "HIGH:-AES+SHA1:AES+SHA1",
  /* A rule is read against OpenSSL's whole TLS 1.2 suite table, so a class
   * that keeps only suites this engine does not implement leaves the option
   * valid with nothing to negotiate: the exclusions that follow it can still
   * empty the list, and a bare suite OpenSSL carries is accepted. */
  "DEFAULT:!kRSA:!kECDHE",
  "AES128-SHA:!AES128-SHA:kDHE+AES",
  "DHE-RSA-AES128-GCM-SHA256",
  /* Suite B modes are not enabled because curve/certificate/signature
   * restrictions are not enforced by the cipher-list parser alone. */
  "DEFAULT:SUITEB128",
];

/* Strings OpenSSL refuses: a non-leading DEFAULT matches nothing, a
 * malformed directive or an empty intersection component is an invalid
 * command, and a list left empty is no cipher match. */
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
  ["HIGH:!kRSA+", "ERR_SSL_INVALID_COMMAND"],
  ["HIGH:!+kRSA", "ERR_SSL_INVALID_COMMAND"],
  ["HIGH:!kRSA+!AES", "ERR_SSL_INVALID_COMMAND"],
  ["HIGH:!kRSA++AES", "ERR_SSL_INVALID_COMMAND"],
  ["kRSA+BOGUS", "ERR_SSL_NO_CIPHER_MATCH"],
  ["AES128-SHA+AES256-SHA", "ERR_SSL_NO_CIPHER_MATCH"],
  ["AES128-SHA:!kRSA+AES", "ERR_SSL_NO_CIPHER_MATCH"],
  ["!kRSA+AES", "ERR_SSL_NO_CIPHER_MATCH"],
  ["!aNULL+AES", "ERR_SSL_NO_CIPHER_MATCH"],
  /* The rule after an intersection applies even when the intersection
   * selects nothing, so a suffix can still empty the list or be a malformed
   * directive. */
  ["AES128-SHA:!AES+ECDHE!kRSA", "ERR_SSL_NO_CIPHER_MATCH"],
  ["AES128-SHA:!AES+ECDHE@BAD", "ERR_SSL_INVALID_COMMAND"],
  /* Operands whose masks meet no suite at all select nothing. */
  ["AESGCM+SHA1", "ERR_SSL_NO_CIPHER_MATCH"],
  ["MEDIUM+AES128-SHA", "ERR_SSL_NO_CIPHER_MATCH"],
  ["ECDHE+AES128-SHA", "ERR_SSL_NO_CIPHER_MATCH"],
  ["kRSA+CHACHA20", "ERR_SSL_NO_CIPHER_MATCH"],
  /* The list is emptied by rules over suites this engine does not implement:
   * a class another rule removes, and an intersection OpenSSL carries no
   * suite for. */
  ["kDHE+AES:!kDHE", "ERR_SSL_NO_CIPHER_MATCH"],
  ["ARIA+SHA256", "ERR_SSL_NO_CIPHER_MATCH"],
  /* The trailing '+' starts an empty intersection operand after a suite name
   * both tables carry. */
  ["DEFAULT:!AES+DHE-RSA-AES128-GCM-SHA256+", "ERR_SSL_INVALID_COMMAND"],
];

/* The TLS 1.2 suites this engine implements, in OpenSSL's preference order.
 * This fixed set is the membership oracle: `openssl ciphers` also lists
 * suites the engine cannot offer, and reports its TLS 1.3 suites separately,
 * so a parsed list is compared to OpenSSL's list restricted to these names. A
 * parser that drops one of them fails on membership, not only on order. */
const ENGINE_SUITES = new Set([
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-SHA",
  "ECDHE-RSA-AES256-SHA",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-RSA-AES128-SHA",
  "AES256-GCM-SHA384",
  "AES128-GCM-SHA256",
  "AES256-SHA",
  "AES128-SHA",
]);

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
        const level = Number(/^level (-?\d+) open \d+$/.exec(lines[0]!)?.[1]);
        expect(level, `${ciphers}: ${stdout}`).toBeGreaterThanOrEqual(-1);
        const parsed = lines.slice(1);
        const { stdout: openSsl } = await exec("openssl", ["ciphers", "-s", "-v", ciphers]);
        const expected = openSsl
          .split("\n")
          .map((line) => line.trim().split(/\s+/)[0]!)
          .filter((name) => ENGINE_SUITES.has(name));
        expect(parsed, ciphers).toEqual(expected);
      }
      for (const [bad, code] of ERRORS) {
        const { stdout } = await exec(bin, [bad]);
        expect(stdout.trim(), bad).toBe(`error ${code}`);
        // OpenSSL's own command refuses the same string.
        await expect(exec("openssl", ["ciphers", "-s", "-v", bad])).rejects.toBeTruthy();
      }
      /* OpenSSL applies @SECLEVEL to its whole TLS 1.2 table, not only to the
       * suites this engine can offer: a weak suite (NULL-SHA encrypts nothing,
       * so it counts 0 bits), an anonymous one (ADH), a static-RSA exchange, a
       * non-forward-secret PSK exchange or a SHA-1 MAC that the level refuses
       * leaves the list empty, and a TLS 1.2 bound then reports no ciphers
       * available. The surviving count must equal the list `openssl ciphers`
       * reports for the same string, so the level's 80/112/128/192/256-bit
       * floors and its forward-secrecy rule are read the way OpenSSL reads
       * them. PSK and SRP suites are not in that count even at level 0: this
       * client registers no PSK or SRP callback, so OpenSSL drops them before
       * the handshake, and `openssl ciphers` omits them unless -psk/-srp asks
       * for them. CCM8 joins that list at level 0 only: OpenSSL 3.2 counts its
       * 8-byte tag as 64 bits, where 3.0 still counted its 128-bit key, so the
       * host's `openssl ciphers` is no oracle for it at level 1 and the row is
       * asserted below instead. */
      const LEVELS = [
        "NULL-SHA:@SECLEVEL=0",
        "NULL-SHA:@SECLEVEL=1",
        "ADH-AES128-GCM-SHA256:@SECLEVEL=0",
        "ADH-AES128-GCM-SHA256:@SECLEVEL=1",
        "AES128-CCM8:@SECLEVEL=0",
        "DHE-RSA-AES128-GCM-SHA256:@SECLEVEL=3",
        "DHE-RSA-AES128-GCM-SHA256:@SECLEVEL=4",
        "ECDHE-RSA-AES256-SHA:@SECLEVEL=3",
        "ECDHE-RSA-AES256-SHA:@SECLEVEL=4",
        "PSK-AES128-GCM-SHA256:@SECLEVEL=3",
        "DHE-PSK-AES256-CBC-SHA384:@SECLEVEL=3",
        /* A NULL-encryption suite is `SSL_STRONG_NONE`, so the intersection
         * keeps it; the level decides whether the client may offer it. */
        "COMPLEMENTOFDEFAULT+NULL-SHA:@SECLEVEL=0",
        /* PSK and SRP suites need a callback this client never sets. */
        "PSK-AES128-GCM-SHA256:@SECLEVEL=0",
        "SRP-AES-128-CBC-SHA:@SECLEVEL=0",
        "DEFAULT:@SECLEVEL=5",
      ];
      for (const ciphers of LEVELS) {
        const { stdout } = await exec(bin, [ciphers]);
        const open = /^level \d+ open (\d+)$/.exec(stdout.split("\n")[0]!);
        expect(open, `${ciphers}: ${stdout}`).not.toBeNull();
        /* No -psk/-srp: the client has no callbacks for those suites, so the
         * list it can offer leaves them out and OpenSSL's command agrees. */
        const { stdout: list } = await exec("openssl", ["ciphers", "-s", "-tls1_2", ciphers]);
        const trimmed = list.trim();
        const expected = trimmed === "" ? 0 : trimmed.split(":").length;
        expect(Number(open![1]), ciphers).toBe(expected);
      }
      /* A rule string that starts with a Suite B mode is refused whole.
       * OpenSSL rewrites the entire string to the mode's TLS 1.2 suites, but
       * this runtime enforces none of Suite B's curve, certificate and
       * signature restrictions, so it must neither offer those suites nor --
       * as dropping the unrecognized name did -- keep the rest of the string,
       * where SUITEB128:AES added all twelve AES suites instead of none. */
      for (const ciphers of ["SUITEB128:AES", "SUITEB128ONLY:AES", "SUITEB192:AES"]) {
        const { stdout } = await exec(bin, [ciphers]);
        expect(stdout.trim(), ciphers).toBe("error ERR_SSL_NO_CIPHER_MATCH");
      }
      /* NULL-encryption suites carry OpenSSL's `SSL_STRONG_NONE` rather than
       * "no class", so COMPLEMENTOFDEFAULT+NULL-SHA narrows to NULL-SHA: the
       * option is accepted, and only the level decides whether the handshake
       * can offer it (`openssl ciphers` lists the suite at level 0). */
      const nullComplement = await exec(bin, ["COMPLEMENTOFDEFAULT+NULL-SHA"]);
      expect(nullComplement.stdout.split("\n")[0]).toBe("level -1 open 1");
      const nullComplementOpen = await exec(bin, ["COMPLEMENTOFDEFAULT+NULL-SHA:@SECLEVEL=0"]);
      expect(nullComplementOpen.stdout.split("\n")[0]).toBe("level 0 open 1");
      /* PSK and SRP suites are dropped by a client with no callback for
       * them, so a PSK-only list leaves nothing to negotiate: Node reports
       * ERR_SSL_NO_CIPHERS_AVAILABLE for it under a TLS 1.2 bound, which the
       * count here (0) is what the caller turns into that error. */
      for (const ciphers of [
        "PSK-AES128-GCM-SHA256:@SECLEVEL=0",
        "SRP-AES-128-CBC-SHA:@SECLEVEL=0",
      ]) {
        const { stdout } = await exec(bin, [ciphers]);
        expect(stdout.split("\n")[0], ciphers).toBe("level 0 open 0");
      }
      /* A CCM8 suite's 8-byte tag leaves it 64 bits of strength, under the
       * level-1 floor: the engine reads the tag the way OpenSSL 3.2 and the
       * OpenSSL Node 24 bundles do. The `openssl ciphers` CI runs (Ubuntu
       * 24.04's 3.0) counts only the 128-bit key, so it cannot state the
       * count. */
      const ccm8 = await exec(bin, ["AES128-CCM8:@SECLEVEL=1"]);
      expect(ccm8.stdout.split("\n")[0]).toBe("level 1 open 0");
      const secLevel = await exec(bin, ["DEFAULT:AES128-SHA:@SECLEVEL=2"]);
      expect(secLevel.stdout.split("\n")[0]).toMatch(/^level 2 open \d+$/);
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
      /* getCipher() names every suite the engine negotiates, and reports the
       * version SSL_CIPHER_get_version gives it: the protocol the suite was
       * defined in, not the one negotiated. The fourteen table rows the engine
       * offers come first, then the TLS 1.2 CBC suites mbedTLS negotiates
       * while the cipher-string table keeps them id-less (so an explicit
       * cipher string cannot select them), then an id no suite has. */
      const GET_CIPHER = [
        "ECDHE-ECDSA-AES256-GCM-SHA384 TLSv1.2",
        "ECDHE-RSA-AES256-GCM-SHA384 TLSv1.2",
        "ECDHE-ECDSA-CHACHA20-POLY1305 TLSv1.2",
        "ECDHE-RSA-CHACHA20-POLY1305 TLSv1.2",
        "ECDHE-ECDSA-AES128-GCM-SHA256 TLSv1.2",
        "ECDHE-RSA-AES128-GCM-SHA256 TLSv1.2",
        "ECDHE-ECDSA-AES256-SHA TLSv1.0",
        "ECDHE-RSA-AES256-SHA TLSv1.0",
        "ECDHE-ECDSA-AES128-SHA TLSv1.0",
        "ECDHE-RSA-AES128-SHA TLSv1.0",
        "AES256-GCM-SHA384 TLSv1.2",
        "AES128-GCM-SHA256 TLSv1.2",
        "AES256-SHA SSLv3",
        "AES128-SHA SSLv3",
        "ECDHE-RSA-AES128-SHA256 TLSv1.2",
        "ECDHE-RSA-AES256-SHA384 TLSv1.2",
        "ECDHE-ECDSA-AES128-SHA256 TLSv1.2",
        "ECDHE-ECDSA-AES256-SHA384 TLSv1.2",
        "unmapped -",
      ];
      const { stdout: named } = await exec(bin, ["--get-cipher"]);
      expect(named.trim().split("\n")).toEqual(GET_CIPHER);
      /* `openssl ciphers -v` states the same per-suite version, spelling TLS
       * 1.0 "TLSv1" where SSL_CIPHER_get_version says "TLSv1.0". */
      for (const row of GET_CIPHER.slice(0, -1)) {
        const [name, version] = row.split(" ") as [string, string];
        const { stdout: verbose } = await exec("openssl", ["ciphers", "-s", "-v", name]);
        const line = verbose.split("\n").find((text) => text.split(/\s+/)[0] === name);
        expect(line, name).toBeDefined();
        expect(version, name).toBe(line!.split(/\s+/)[1]!.replace(/^TLSv1$/, "TLSv1.0"));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300_000,
);
