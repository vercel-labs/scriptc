// https.Agent pools kept-alive sockets by the TLS options Node's getName
// keys, ecdhCurve included: two requests that ask for different group lists
// never share a connection, so a request for the hybrid group cannot ride a
// socket that negotiated a classical one (its handshake would keep the old
// group instead of failing).
import * as https from "node:https";
import { readFileSync } from "node:fs";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");

let connections = 0;
let port = 0;
const server = https.createServer({ key, cert }, (req, res) => {
  res.end("ok");
});
server.on("connection", () => {
  connections += 1;
});

const agent = new https.Agent({ keepAlive: true });

function plain(label: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const req = https.request(
      { host: "127.0.0.1", port: port, path: "/", agent: agent, rejectUnauthorized: false },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        res.on("end", () => {
          console.log(label, res.statusCode, body, req.reusedSocket);
          resolve();
        });
      },
    );
    req.end();
  });
}

function curve(ecdhCurve: string, label: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port: port,
        path: "/",
        agent: agent,
        rejectUnauthorized: false,
        ecdhCurve: ecdhCurve,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        res.on("end", () => {
          console.log(label, res.statusCode, body, req.reusedSocket);
          resolve();
        });
      },
    );
    req.end();
  });
}

server.listen(0, "127.0.0.1", async () => {
  port = (server.address() as { port: number }).port;
  await plain("plain 1");
  await plain("plain 2");
  await curve("X25519", "x25519 1");
  await curve("X25519", "x25519 2");
  await curve("X25519MLKEM768", "hybrid 1");
  await curve("X25519MLKEM768", "hybrid 2");
  await plain("plain 3");
  console.log("connections", connections);
  agent.destroy();
  server.close();
  server.closeAllConnections();
});
