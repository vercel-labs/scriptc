// requestTls reaches the origin TLS connection whole: a checkServerIdentity
// given there replaces the built-in hostname check, so a pinning callback
// that refuses the origin's certificate fails the request, as it does when
// the record goes to tls.connect.
import { readFileSync } from "node:fs";
import * as https from "node:https";
import * as net from "node:net";
import { ProxyAgent, request } from "undici";

const pem = (name: string): string => readFileSync(`tls/${name}`, "utf8");

const origin = https.createServer(
  { key: pem("named.key"), cert: pem("named.pem") },
  (_req, res) => {
    res.end("origin answer");
  },
);

const proxy = net.createServer((socket) => {
  let head = "";
  let tunnelled = false;
  socket.on("data", (chunk: Buffer) => {
    if (tunnelled) return;
    head += chunk.toString("latin1");
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    tunnelled = true;
    const target = head.split(" ")[1] ?? "";
    const upstream = net.connect(
      Number(target.slice(target.lastIndexOf(":") + 1)),
      "127.0.0.1",
      () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(socket);
        socket.pipe(upstream);
      },
    );
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  socket.on("error", () => {});
});

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
}

const originPort = await listen(origin);
const proxyPort = await listen(proxy);

const agent = new ProxyAgent({
  uri: `http://127.0.0.1:${proxyPort}`,
  requestTls: {
    ca: pem("ca.pem"),
    checkServerIdentity: () => new Error("pin rejected"),
  },
});
try {
  const res = await request(`https://origin.test:${originPort}/p`, { dispatcher: agent });
  console.log(`answer ${res.statusCode} ${await res.body.text()}`);
} catch (err) {
  console.log(`threw ${(err as Error).message}`);
} finally {
  await agent.close().catch(() => {});
  proxy.close();
  origin.close();
}
