// A directly trusted intermediate: OpenSSL's CRL check walks past the
// trust anchor and needs the intermediate's issuer's CRL, so an intermediate
// that is in `ca` is still checked (and is not accepted when the issuer
// certificate is absent, even if its CRL lists it).
import { readFileSync } from "node:fs";
import tls from "node:tls";

const D = "tests/fixtures/server/certs";
const leaf = readFileSync(`${D}/int-leaf.pem`);
const chain = Buffer.concat([leaf, readFileSync(`${D}/int-ca.pem`)]);
const key = readFileSync(`${D}/int-leaf-key.pem`);
const intCa = readFileSync(`${D}/int-ca.pem`);
const root = readFileSync(`${D}/ca.pem`);
const leafClean = readFileSync(`${D}/int-leaf-crl-clean.pem`);
const intClean = readFileSync(`${D}/int-crl-clean.pem`);
const intRevoked = readFileSync(`${D}/int-crl-revoked.pem`);

async function cell(label, cert, trust, crl) {
  const server = tls.createServer({ cert, key }, (socket) => socket.end("ok"));
  server.on("tlsClientError", () => {});
  const port = await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  );
  await new Promise((done) => {
    const client = tls.connect({ port, host: "127.0.0.1", servername: "localhost", ca: trust, crl });
    client.on("secureConnect", () => {
      console.log(label, "secure", client.authorized);
      client.end();
      done(undefined);
    });
    client.on("error", (error) => {
      console.log(label, error.code, JSON.stringify(error.message));
      done(undefined);
    });
  });
  server.close();
}

// The intermediate is the only trust anchor: its issuer (the root) is not
// in `ca`, so the CRL that would revoke it cannot be verified and the check
// reports the missing CRL rather than accepting the chain.
await cell("trusted-int-revoked", chain, [intCa], [leafClean, intRevoked]);
await cell("trusted-int-clean", chain, [intCa], [leafClean, intClean]);
// The leaf alone with its clean CRL: the intermediate still has no
// verifiable CRL.
await cell("trusted-int-leaf-only", leaf, [intCa], [leafClean]);
// With the root also trusted, the intermediate's CRL verifies: revoked.
await cell("trusted-int-root-revoked", chain, [intCa, root], [leafClean, intRevoked]);
// The same chain with the clean intermediate CRL.
await cell("trusted-int-root-clean", chain, [intCa, root], [leafClean, intClean]);
