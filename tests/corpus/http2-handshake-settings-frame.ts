// performServerHandshake(socket, options) takes the whole settings record
// into the session's first SETTINGS frame, not only maxConcurrentStreams:
// the peer's remoteSettings and, once it acknowledges the frame, the
// session's own localSettings answer every configured value.
import * as http2 from "node:http2";
import * as tls from "node:tls";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const lines: string[] = [];
let acked = false;
let client: http2.ClientHttp2Session | null = null;
let server: tls.Server | null = null;
const report = (): void => {
  if (!acked || client === null || server === null) return;
  client.destroy();
  const done = server;
  server = null;
  done.close(() => {
    for (const line of lines.sort()) console.log(line);
  });
};

server = tls.createServer({ key, cert, ALPNProtocols: ["h2"] }, (socket) => {
  const session = http2.performServerHandshake(socket, {
    settings: { maxConcurrentStreams: 2, maxFrameSize: 32768, initialWindowSize: 1048576 },
  });
  session.on("localSettings", (settings) => {
    lines.push(
      `acked mcs ${String(settings.maxConcurrentStreams)} frame ${String(settings.maxFrameSize)} window ${String(settings.initialWindowSize)}`,
    );
    acked = true;
    report();
  });
  session.on("stream", (stream) => {
    stream.on("error", () => {});
  });
  session.on("error", () => {});
});
server.listen(0, "127.0.0.1", () => {
  client = http2.connect(`https://127.0.0.1:${((server as tls.Server).address() as AddressInfo).port}`, {
    rejectUnauthorized: false,
  });
  client.on("remoteSettings", (settings) => {
    lines.push(
      `remote mcs ${String(settings.maxConcurrentStreams)} frame ${String(settings.maxFrameSize)} window ${String(settings.initialWindowSize)}`,
    );
  });
  client.on("error", () => {});
});
setTimeout(report, 5000);
