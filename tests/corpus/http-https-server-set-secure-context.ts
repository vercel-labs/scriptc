// https.Server.setSecureContext: connections made after the call serve the
// replacement context's certificate; connections already open keep theirs.
import * as https from "node:https";
import * as tls from "node:tls";
import { readFileSync } from "node:fs";
import type { TLSSocket } from "node:tls";

const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
const server = https.createServer(
  {
    key: readFileSync(`${certs}/localhost-key.pem`),
    cert: readFileSync(`${certs}/localhost.pem`),
  },
  (_req, res) => {
    res.end("ok");
  },
);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") return;
  const one = (label: string, servername: string, done: () => void): void => {
    https.get(
      {
        host: "127.0.0.1",
        port: address.port,
        path: "/",
        ca,
        rejectUnauthorized: false,
        agent: false,
        servername,
      },
      (res) => {
        const sock = res.socket as unknown as TLSSocket;
        console.log(label, String(sock.getPeerCertificate().subject.CN), res.statusCode);
        res.resume();
        res.on("end", () => done());
      },
    );
  };
  one("first", "", () => {
    // addContext with a tls.createSecureContext result serves the SNI name
    server.addContext(
      "alt.localhost",
      tls.createSecureContext({
        key: readFileSync(`${certs}/alt-key.pem`),
        cert: readFileSync(`${certs}/alt.pem`),
      }),
    );
    one("sni", "alt.localhost", () => {
      server.setSecureContext({
        key: readFileSync(`${certs}/alt-key.pem`),
        cert: readFileSync(`${certs}/alt.pem`),
      });
      one("second", "", () => server.close());
    });
  });
});
