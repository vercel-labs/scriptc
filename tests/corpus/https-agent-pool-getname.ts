// The agent pools sockets by getName's key, so two requests through one
// https.Agent that differ in a keyed TLS option never share a connection.
// Node appends a ca given as a string and the same bytes as a Buffer with the
// same text, so those share a pool; a servername equal to the host keys like
// none, so it reuses the plain connection.
import * as https from "node:https";
import { readFileSync } from "node:fs";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const ca = readFileSync("tests/fixtures/server/certs/ca.pem");
const caText = ca.toString();

let connections = 0;
const server = https.createServer({ key, cert }, (req, res) => res.end("ok"));
server.on("connection", () => connections++);

function getWithBufferCa(port: number, agent: https.Agent, path: string, servername: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const options = { host: "localhost", port, path, agent, ca, servername };
    const req = https.request(options, (res) => {
      res.resume();
      res.on("end", () => {
        console.log(path, "reused", String(req.reusedSocket));
        resolve();
      });
    });
    req.on("error", (e: Error) => {
      console.log(path, "error", e.message);
      resolve();
    });
    req.end();
  });
}

function getWithTextCa(port: number, agent: https.Agent, path: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const req = https.request({ host: "localhost", port, path, agent, ca: caText }, (res) => {
      res.resume();
      res.on("end", () => {
        console.log(path, "reused", String(req.reusedSocket));
        resolve();
      });
    });
    req.on("error", (e: Error) => {
      console.log(path, "error", e.message);
      resolve();
    });
    req.end();
  });
}

server.listen(0, "127.0.0.1", async () => {
  const port = (server.address() as { port: number }).port;
  const agent = new https.Agent({ keepAlive: true });
  await getWithBufferCa(port, agent, "/a", "");
  await getWithTextCa(port, agent, "/b");
  await getWithBufferCa(port, agent, "/c", "");
  await getWithBufferCa(port, agent, "/d", "localhost");
  console.log("connections", connections);
  agent.destroy();
  server.close();
});
