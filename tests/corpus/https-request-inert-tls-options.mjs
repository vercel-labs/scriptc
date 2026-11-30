// Node accepts client-side TLS options OpenSSL ignores (honorCipherOrder,
// dhparam, sessionIdContext): they change nothing on the wire, but they are
// part of the agent's getName key, so two requests that differ only in one
// of them never share a pooled socket. The runtime used to refuse them.
import * as https from "node:https";
import { readFileSync } from "node:fs";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const ca = readFileSync("tests/fixtures/server/certs/ca.pem");

let connections = 0;
const server = https.createServer({ key, cert }, (req, res) => res.end("ok"));
server.on("connection", () => connections++);

function get(port, agent, path, honorCipherOrder, sessionIdContext) {
  const options = { host: "localhost", port, path, agent, ca, honorCipherOrder, sessionIdContext };
  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      res.resume();
      res.on("end", () => {
        console.log(path, "reused", String(req.reusedSocket));
        resolve();
      });
    });
    req.on("error", (e) => {
      console.log(path, "error", String(e.code));
      resolve();
    });
    req.end();
  });
}

server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const agent = new https.Agent({ keepAlive: true });
  await get(port, agent, "/a", false, undefined);
  await get(port, agent, "/b", true, undefined);
  await get(port, agent, "/c", false, undefined);
  await get(port, agent, "/d", false, "ctx");
  await get(port, agent, "/e", false, "ctx");
  console.log("connections", connections);
  agent.destroy();
  server.close();
});
