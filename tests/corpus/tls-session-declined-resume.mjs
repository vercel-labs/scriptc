// A session captured on a connection whose chain did not verify carries that
// verdict. A verifying connection offers it for resumption; a server that
// cannot resume it (fresh ticket keys) runs a full handshake instead, and
// THAT handshake's verification is the one that counts: Node connects, with
// the fresh trusted chain. Refusing the session up front would fail here.
import tls from "node:tls";
import { readFileSync } from "node:fs";

const D = "tests/fixtures/server/certs";
const ca = readFileSync(`${D}/ca.pem`);
const key = readFileSync(`${D}/localhost-key.pem`);
const cert = readFileSync(`${D}/localhost.pem`);

const first = tls.createServer({ key, cert }, (s) => {
  s.on("error", () => {});
  s.end("hi");
});
await new Promise((r) => first.listen(0, "127.0.0.1", r));
let session;
await new Promise((resolve) => {
  const a = tls.connect({
    port: first.address().port,
    host: "127.0.0.1",
    servername: "localhost",
    rejectUnauthorized: false,
  });
  a.on("session", (s) => {
    session = s;
  });
  a.on("secureConnect", () => console.log("A authorized", a.authorized));
  a.on("error", (e) => console.log("A error", e.code));
  a.resume();
  a.on("close", () => resolve());
});
await new Promise((r) => first.close(r));

// A second server has its own session ticket keys, so it cannot resume that
// session: the handshake is full, and its verification trusts the peer.
const second = tls.createServer({ key, cert }, (s) => {
  s.on("error", () => {});
  s.end("hi");
});
await new Promise((r) => second.listen(0, "127.0.0.1", r));
await new Promise((resolve) => {
  const b = tls.connect({
    port: second.address().port,
    host: "127.0.0.1",
    ca,
    servername: "localhost",
    rejectUnauthorized: true,
    session,
  });
  b.on("secureConnect", () => {
    console.log("B authorized", b.authorized, "reused", b.isSessionReused());
    b.destroy();
  });
  b.on("error", (e) => console.log("B error", e.code));
  b.on("close", () => resolve());
  b.resume();
});
second.close();
