// mTLS over a Duplex: tlsServer.emit('connection', duplex) hands a stream to
// a TLS server, which wraps it exactly as it wraps an accepted connection.
// A client that presents the CA-signed certificate is authorized and
// accepted; one that presents nothing is refused with Node's handshake
// failure, and the server never fires 'secureConnection' for it.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
const cert = readFileSync(`${certs}/localhost.pem`);
const key = readFileSync(`${certs}/localhost-key.pem`);
const clientCert = readFileSync(`${certs}/client.pem`);
const clientKey = readFileSync(`${certs}/client-key.pem`);

function pair(): [Duplex, Duplex] {
  let left: Duplex;
  let right: Duplex;
  left = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      right.push(chunk);
      done();
    },
  });
  right = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      left.push(chunk);
      done();
    },
  });
  return [left, right];
}

const server = new tls.Server({ cert, key, requestCert: true, ca });
server.on("tlsClientError", (err: Error & { code?: string }) => {
  console.log("server tlsClientError", err.code);
});
server.on("secureConnection", (socket: tls.TLSSocket) => {
  console.log("server secureConnection", socket.authorized, socket.getProtocol());
  socket.on("data", (chunk: Buffer) => {
    console.log("server data", chunk.toString());
    socket.end("hello " + chunk.toString());
  });
});

// The client that presents a certificate: accepted.
const [acceptClient, acceptServer] = pair();
server.emit("connection", acceptServer);
const withCert = tls.connect({
  socket: acceptClient,
  servername: "localhost",
  ca,
  cert: clientCert,
  key: clientKey,
});
withCert.on("secureConnect", () => {
  console.log("mtls client secureConnect", withCert.authorized);
  withCert.write("cert");
});
withCert.on("data", (chunk: Buffer) => {
  console.log("mtls client data", chunk.toString());
  withCert.end();
});
withCert.on("error", (err: Error & { code?: string }) => console.log("mtls client error", err.code));
withCert.on("end", () => {
  // The connection without a certificate: refused at the handshake.
  const [plainClient, plainServer] = pair();
  server.emit("connection", plainServer);
  const without = tls.connect({ socket: plainClient, servername: "localhost", ca });
  let plainError: string | undefined;
  without.on("secureConnect", () => console.log("plain client secureConnect"));
  // The alert reaches the client on a turn Node's loop no longer runs, so
  // the code is recorded rather than printed: the refusal is asserted by the
  // server's tlsClientError and by the client never reaching 'secure'.
  without.on("error", (err: Error & { code?: string }) => {
    plainError = err.code ?? "unknown";
  });
  without.on("close", () => {
    console.log("plain client close");
    process.exit(0);
  });
});
