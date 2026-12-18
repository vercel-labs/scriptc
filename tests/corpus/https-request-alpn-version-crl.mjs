// A request's ALPNProtocols, minVersion/maxVersion and crl are applied to
// the connection it dials, as tls.connect applies them. Node's getName keys
// minVersion/maxVersion and crl, so those never share a socket; ALPNProtocols
// is not in the key, so a request that differs only in ALPN reuses the pooled
// connection (and its negotiated protocol).
//
// The peer is a TLS server that advertises http/1.1 and answers HTTP/1.1 by
// hand, so the negotiated protocol is readable from the client socket.
import * as https from "node:https";
import * as tls from "node:tls";
import { readFileSync } from "node:fs";
const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const ca = readFileSync("tests/fixtures/server/certs/ca.pem");
const crlClean = readFileSync("tests/fixtures/server/certs/crl-clean.pem");

let connections = 0;
const server = tls.createServer({ key, cert, ALPNProtocols: ["http/1.1"] }, (sock) => {
  connections += 1;
  let buffer = "";
  sock.on("error", () => {});
  sock.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    let at = buffer.indexOf("\r\n\r\n");
    while (at !== -1) {
      buffer = buffer.slice(at + 4);
      sock.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
      at = buffer.indexOf("\r\n\r\n");
    }
  });
});

function peek(socket) { return socket.alpnProtocol; }

function get(port, agent, options) {
  return new Promise((resolve) => {
    const req = https.request({ host: "localhost", port, path: "/", ca, agent, ...options }, (res) => {
      const alpn = String(peek(res.socket));
      res.resume();
      res.on("end", () => {
        console.log(options.label, res.statusCode, "alpn", alpn, "reused", String(req.reusedSocket));
        resolve();
      });
    });
    req.on("error", (e) => { console.log(options.label, "error", String(e.code), e.message.split(":")[0]); resolve(); });
    req.end();
  });
}

server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const agent = new https.Agent({ keepAlive: true });
  await get(port, agent, { label: "alpn-a", ALPNProtocols: ["http/1.1"] });
  await get(port, agent, { label: "alpn-a2", ALPNProtocols: ["http/1.1"] });
  await get(port, agent, { label: "alpn-b", ALPNProtocols: ["http/1.1", "h2"] });
  await get(port, agent, { label: "min12", minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"] });
  await get(port, agent, { label: "crl-ok", crl: crlClean, ALPNProtocols: ["http/1.1"] });
  try { await get(port, agent, { label: "crl-bad", crl: "nope" }); } catch (e) { console.log("crl-bad threw", String(e.code), e.message); }
  console.log("connections", connections);
  agent.destroy();
  server.close();
});
