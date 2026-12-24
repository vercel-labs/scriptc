// TLS over a Duplex pair: new tls.TLSSocket(duplex, { isServer: true })
// runs the server handshake with the stream as its ciphertext side, and
// tls.connect({ socket: duplex }) the client handshake, without a single
// descriptor between them. Events, the negotiated protocol, the decrypted
// bytes both ways, and the close order all follow the plain socket forms.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
const cert = readFileSync(`${certs}/localhost.pem`);
const key = readFileSync(`${certs}/localhost-key.pem`);

// A connected pair: what one side writes arrives as the other's data.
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

const [clientSide, serverSide] = pair();
const server = new tls.TLSSocket(serverSide, { isServer: true, cert, key });
const client = tls.connect({ socket: clientSide, servername: "localhost", ca });

server.on("secureConnect", () => console.log("server: never secureConnect"));
server.on("secure", () => {
  console.log("server secure", server.getProtocol(), server.authorized);
});
server.on("data", (chunk: Buffer) => {
  console.log("server data", chunk.toString());
  server.write("pong");
  server.end();
});
server.on("end", () => console.log("server end"));
server.on("close", (hadError: boolean) => console.log("server close", hadError));

client.on("secureConnect", () => {
  console.log("client secureConnect", client.authorized, client.getProtocol());
  client.write("ping");
});
client.on("data", (chunk: Buffer) => {
  console.log("client data", chunk.toString());
});
client.on("end", () => {
  // Both sides have delivered everything; the test ends here so the close
  // timing of a pair nobody destroys stays out of the comparison.
  console.log("client end");
  process.exit(0);
});
client.on("error", (err: Error & { code?: string }) => console.log("client error", err.code));
client.on("close", (hadError: boolean) => console.log("client close", hadError));
