// A TLS client's `ciphers` string follows OpenSSL's class exclusions: a
// suite the caller excluded, directly or through the class it belongs to,
// is not offered and so is never negotiated. `kRSA` covers the static-RSA
// key-exchange suites, `aRSA` every RSA-authenticated suite (static-RSA and
// ECDHE-RSA), and `SHA1` the CBC-SHA1 suites; `3DES` covers no suite this
// engine offers and changes nothing. A `+` inside a rule names the
// intersection of its classes: `!kRSA+AES` drops the static-RSA AES suites
// and leaves the ECDHE ones, an intersection with no suite here
// (`kRSA+CHACHA20`) changes nothing, and one that keeps the named suite
// (`!AES+ECDHE`) leaves it. The rules after an intersection are rules of
// their own, so `!AES+ECDHE!kRSA` still excludes the static-RSA suites. A
// list that names a suite and then excludes it is empty, which is Node's
// ERR_SSL_NO_CIPHER_MATCH, and a list whose remaining suites the server
// cannot use fails the handshake. The expected output is Node 24's.
import { readFileSync } from "node:fs";
import * as tls from "node:tls";

const dir = "tests/fixtures/server/certs/";
const ca = readFileSync(dir + "ca.pem");
const rsaCert = readFileSync(dir + "localhost-rsa.pem");
const rsaKey = readFileSync(dir + "localhost-rsa-key.pem");
const ecCert = readFileSync(dir + "localhost.pem");
const ecKey = readFileSync(dir + "localhost-key.pem");

/** The static-RSA key-exchange suites this engine can offer. */
const STATIC_RSA = [
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
];
/** The CBC-SHA1 suites this engine can offer. */
const CBC_SHA1 = [
  "AES128-SHA",
  "AES256-SHA",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-RSA-AES256-SHA",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-ECDSA-AES256-SHA",
];

/** The negotiated suite's name; the engine reports "unmapped" for a suite
 * it negotiated before it can name it. */
function suiteName(socket: tls.TLSSocket): string {
  try {
    return socket.getCipher().name;
  } catch {
    return "unmapped";
  }
}

/** The behavior class of a negotiated suite, so a row whose two engines
 * order the suites differently still compares its outcome. */
function suiteClass(socket: tls.TLSSocket): string {
  const name = suiteName(socket);
  if (STATIC_RSA.includes(name)) return "static-rsa";
  if (CBC_SHA1.includes(name)) return "cbc-sha1";
  return "other";
}

function listen(server: tls.Server): Promise<number> {
  return new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );
}

/** One dial: print the negotiated suite, Node's synchronous cipher-list
 * rejection, or that the handshake did not complete. */
function attempt(label: string, port: number, ciphers: string, maxVersion: "TLSv1.2"): Promise<void> {
  return new Promise<void>((resolve) => {
    let socket: tls.TLSSocket;
    try {
      socket = tls.connect(
        { host: "127.0.0.1", port, servername: "localhost", ca, ciphers, maxVersion },
        () => {
          console.log(`${label}: connected ${suiteName(socket)}`);
          socket.end();
          resolve();
        },
      );
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      console.log(
        `${label}: threw ${String(error.name)} ${String(error.code)}: ${String(error.message)}`,
      );
      resolve();
      return;
    }
    socket.on("error", () => {
      console.log(`${label}: rejected`);
      resolve();
    });
  });
}

/** One dial whose engines may order the same suite set differently: report
 * the suite's class instead of its name. */
function attemptClass(label: string, port: number, ciphers: string, maxVersion: "TLSv1.2"): Promise<void> {
  return new Promise<void>((resolve) => {
    let socket: tls.TLSSocket;
    try {
      socket = tls.connect(
        { host: "127.0.0.1", port, servername: "localhost", ca, ciphers, maxVersion },
        () => {
          console.log(`${label}: connected ${suiteClass(socket)}`);
          socket.end();
          resolve();
        },
      );
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      console.log(
        `${label}: threw ${String(error.name)} ${String(error.code)}: ${String(error.message)}`,
      );
      resolve();
      return;
    }
    socket.on("error", () => {
      console.log(`${label}: rejected`);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const rsa = tls.createServer({ key: rsaKey, cert: rsaCert }, (socket) => socket.end("ok"));
  const ec = tls.createServer({ key: ecKey, cert: ecCert }, (socket) => socket.end("ok"));
  const rsaPort = await listen(rsa);
  const ecPort = await listen(ec);

  await attempt("kRSA removes static RSA", rsaPort, "AES128-SHA:!kRSA", "TLSv1.2");
  await attempt(
    "kRSA+AES removes a static RSA suite",
    rsaPort,
    "AES128-SHA:!kRSA+AES",
    "TLSv1.2",
  );
  await attempt(
    "kRSA+AES keeps ECDHE-RSA",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!kRSA+AES",
    "TLSv1.2",
  );
  await attempt(
    "kRSA+SHA1 keeps GCM",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!kRSA+SHA1",
    "TLSv1.2",
  );
  await attempt(
    "kRSA+CHACHA20 changes nothing",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!kRSA+CHACHA20",
    "TLSv1.2",
  );
  await attempt(
    "an intersection keeps a suite outside it",
    rsaPort,
    "AES128-SHA:!AES+ECDHE",
    "TLSv1.2",
  );
  await attempt(
    "a rule after an intersection still applies",
    rsaPort,
    "AES128-SHA:!AES+ECDHE!kRSA",
    "TLSv1.2",
  );
  await attempt(
    "kRSA keeps ECDHE-RSA",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!kRSA",
    "TLSv1.2",
  );
  await attempt(
    "aRSA removes ECDHE-RSA",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!aRSA",
    "TLSv1.2",
  );
  await attempt("aRSA removes static RSA", rsaPort, "AES128-GCM-SHA256:!aRSA", "TLSv1.2");
  await attempt("SHA1 removes CBC-SHA1", rsaPort, "ECDHE-RSA-AES128-SHA:!SHA1", "TLSv1.2");
  await attempt(
    "SHA1 keeps GCM",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!SHA1",
    "TLSv1.2",
  );
  await attempt(
    "3DES changes nothing",
    rsaPort,
    "ECDHE-RSA-AES128-GCM-SHA256:!3DES",
    "TLSv1.2",
  );
  await attemptClass("ALL without RSA auth", rsaPort, "ALL:!aRSA", "TLSv1.2");
  await attemptClass("HIGH without static RSA", rsaPort, "HIGH:!kRSA", "TLSv1.2");
  await attemptClass("HIGH without CBC-SHA1", rsaPort, "HIGH:!SHA1", "TLSv1.2");
  await attemptClass("HIGH without 3DES", rsaPort, "HIGH:!3DES", "TLSv1.2");
  await attempt(
    "aRSA keeps ECDHE-ECDSA",
    ecPort,
    "ECDHE-ECDSA-AES128-GCM-SHA256:!aRSA",
    "TLSv1.2",
  );
  await attempt("SHA1 removes ECDHE-ECDSA CBC", ecPort, "ECDHE-ECDSA-AES128-SHA:!SHA1", "TLSv1.2");
  await attempt(
    "kRSA keeps ECDHE-ECDSA",
    ecPort,
    "ECDHE-ECDSA-AES128-GCM-SHA256:!kRSA",
    "TLSv1.2",
  );

  rsa.close();
  ec.close();
}

void main();
