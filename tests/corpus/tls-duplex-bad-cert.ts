// A failed verification over a Duplex: tls.connect({ socket }) with no CA
// trusts no local certificate, so the handshake fails exactly as it does
// over a TCP socket — Node's error code and message, then the close, with
// nothing decrypted delivered either way.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const cert = readFileSync(`${certs}/localhost.pem`);
const key = readFileSync(`${certs}/localhost-key.pem`);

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
server.on("secure", () => console.log("server secure"));
server.on("data", (chunk: Buffer) => console.log("server data", chunk.toString()));
server.on("error", (err: Error & { code?: string }) => console.log("server error", err.code));

const client = tls.connect({ socket: clientSide, servername: "localhost" });
client.on("secureConnect", () => console.log("client secureConnect"));
client.on("data", (chunk: Buffer) => console.log("client data", chunk.toString()));
client.on("error", (err: Error & { code?: string }) => {
  console.log("client error", err.code);
  console.log("client error message", err.message);
});
client.on("close", () => {
  console.log("client close");
  process.exit(0);
});
