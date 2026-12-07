/* @SECLEVEL's signature-algorithm floor takes part in the handshake, not
 * only in the offered cipher list: OpenSSL's 192-bit level 4 no longer
 * offers SHA-256 signature algorithms, and its 256-bit level 5 offers only
 * SHA-512 ones. A server that can only sign with a weaker algorithm then has
 * no signature algorithm in common and the handshake fails with the same
 * alert Node reports. SHA-384 is still accepted at level 4 and SHA-512 at
 * level 5, and SHA-256 stays available below level 4.
 *
 * The same program runs under Node and against the compiled binary; the
 * server supplies the weaker or stronger signature algorithm through
 * `sigalgs`, and the P-521 leaf needed for level 5 comes from `openssl`. */
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:tls";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const certs = join(repoRoot, "tests/fixtures/server/certs");

function has(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const PROGRAM = `
import * as tls from "node:tls";

function attempt(label: string, port: number, ciphers: string): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = (line: string): void => {
      if (done) return;
      done = true;
      console.log(label, line);
      resolve();
    };
    const socket = tls.connect(
      {
        host: "127.0.0.1",
        port,
        ciphers,
        rejectUnauthorized: false,
        minVersion: "TLSv1.2",
        maxVersion: "TLSv1.2",
      },
      () => {
        finish("ok");
        socket.destroy();
      },
    );
    socket.on("error", (err) => {
      finish((err as NodeJS.ErrnoException).code ?? "error");
      socket.destroy();
    });
  });
}

async function main(): Promise<void> {
  const rsa = Number(process.env.SHA256_PORT);
  const sha384 = Number(process.env.SHA384_PORT);
  const sha512 = Number(process.env.SHA512_PORT);
  await attempt("sha256 level3", rsa, "ECDHE-RSA-AES256-GCM-SHA384:@SECLEVEL=3");
  await attempt("sha256 level4", rsa, "ECDHE-RSA-AES256-GCM-SHA384:@SECLEVEL=4");
  await attempt("sha384 level4", sha384, "ECDHE-ECDSA-AES256-GCM-SHA384:@SECLEVEL=4");
  await attempt("sha384 level5", sha384, "ECDHE-ECDSA-AES256-GCM-SHA384:@SECLEVEL=5");
  await attempt("sha512 level5", sha512, "ECDHE-ECDSA-AES256-GCM-SHA384:@SECLEVEL=5");
}

void main();
`;

function listen(server: Server): Promise<number> {
  return new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );
}

test.skipIf(process.platform !== "linux" || process.arch !== "x64" || !has("openssl", ["version"]))(
  "the security level limits the handshake signature algorithms",
  { timeout: 300_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-tls-sigalgs-"));
    const keyPath = join(dir, "p521-key.pem");
    const certPath = join(dir, "p521.pem");
    const servers: Server[] = [];
    try {
      await exec("openssl", [
        "ecparam",
        "-name",
        "secp521r1",
        "-genkey",
        "-noout",
        "-out",
        keyPath,
      ]);
      await exec("openssl", [
        "req",
        "-x509",
        "-new",
        "-key",
        keyPath,
        "-sha512",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-out",
        certPath,
      ]);
      const rsaKey = await readFile(join(certs, "localhost-rsa-key.pem"));
      const rsaCert = await readFile(join(certs, "localhost-rsa.pem"));
      const p521Key = await readFile(keyPath);
      const p521Cert = await readFile(certPath);
      const serve = (
        key: Buffer,
        cert: Buffer,
        cipher: string,
        ecdhCurve: string,
        sigalgs: string,
      ): Server => {
        const server = createServer({
          key,
          cert,
          ciphers: cipher,
          ecdhCurve,
          sigalgs,
          minVersion: "TLSv1.2",
          maxVersion: "TLSv1.2",
        });
        server.on("tlsClientError", () => {});
        servers.push(server);
        return server;
      };
      const [sha256Port, sha384Port, sha512Port] = await Promise.all([
        listen(serve(rsaKey, rsaCert, "ECDHE-RSA-AES256-GCM-SHA384", "P-384", "rsa_pkcs1_sha256")),
        listen(
          serve(
            p521Key,
            p521Cert,
            "ECDHE-ECDSA-AES256-GCM-SHA384",
            "P-521",
            "ecdsa_secp384r1_sha384",
          ),
        ),
        listen(
          serve(
            p521Key,
            p521Cert,
            "ECDHE-ECDSA-AES256-GCM-SHA384",
            "P-521",
            "ecdsa_secp521r1_sha512",
          ),
        ),
      ]);
      const env = {
        ...process.env,
        SHA256_PORT: String(sha256Port),
        SHA384_PORT: String(sha384Port),
        SHA512_PORT: String(sha512Port),
      };

      const source = join(dir, "seclevel-sigalgs.ts");
      await writeFile(source, PROGRAM);
      const { stdout: fromNode } = await exec(process.execPath, [source], {
        cwd: repoRoot,
        env,
        timeout: 120_000,
      });
      expect(fromNode).toBe(
        [
          "sha256 level3 ok",
          "sha256 level4 ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
          "sha384 level4 ok",
          "sha384 level5 ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
          "sha512 level5 ok",
          "",
        ].join("\n"),
      );

      const outPath = join(dir, "seclevel-sigalgs");
      const result = await compile(source, {
        backend: "llvm",
        outDir: dir,
        outPath,
      });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      if (!result.ok) return;
      const { stdout } = await exec(result.binaryPath, [], {
        cwd: repoRoot,
        env,
        timeout: 120_000,
      });
      expect(stdout).toBe(fromNode);
    } finally {
      for (const server of servers) server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
