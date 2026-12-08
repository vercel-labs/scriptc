// A saved session carries the verification verdict of the connection that
// captured it. A session whose CHAIN did not verify is refused by a later
// rejectUnauthorized:true connection with the session's own error (Node
// fails the handshake; it does not fall back to a full handshake), while a
// session whose chain verified but whose custom checkServerIdentity
// rejected the peer resumes like Node's (the JS-side verdict is not part of
// the session).
import tls from "node:tls";
import { readFileSync } from "node:fs";

const D = "tests/fixtures/server/certs";
const ca = readFileSync(`${D}/ca.pem`);
const key = readFileSync(`${D}/localhost-key.pem`);
const cert = readFileSync(`${D}/localhost.pem`);
const server = tls.createServer({ key, cert }, (s) => {
  s.on("error", () => {});
  s.end("hi");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// The chain did not verify: the session is refused by the verifying resume.
let session;
await new Promise((resolve) => {
  const a = tls.connect({ port, host: "127.0.0.1", servername: "localhost", rejectUnauthorized: false });
  a.on("session", (s) => {
    session = s;
  });
  a.on("secureConnect", () => console.log("A authorized", a.authorized));
  a.on("error", (e) => console.log("A error", e.code));
  a.resume();
  a.on("close", () => resolve());
});
await new Promise((resolve) => {
  const b = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost", rejectUnauthorized: true, session });
  b.on("secureConnect", () => {
    console.log("B authorized", b.authorized, "reused", b.isSessionReused());
    b.destroy();
  });
  b.on("error", (e) => console.log("B error", e.code));
  b.on("close", () => resolve());
  b.resume();
});

// The chain verified but the custom verifier rejected: Node resumes.
await new Promise((resolve) => {
  const a = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost", rejectUnauthorized: false, checkServerIdentity: () => new Error("custom reject") });
  a.on("session", (s) => {
    session = s;
  });
  a.on("secureConnect", () => console.log("A authorized", a.authorized));
  a.on("error", (e) => console.log("A error", e.code));
  a.resume();
  a.on("close", () => resolve());
});
await new Promise((resolve) => {
  const b = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost", rejectUnauthorized: true, session });
  b.on("secureConnect", () => {
    console.log("B authorized", b.authorized, "reused", b.isSessionReused());
    b.destroy();
  });
  b.on("error", (e) => console.log("B error", e.code));
  b.on("close", () => resolve());
  b.resume();
});

server.close();
