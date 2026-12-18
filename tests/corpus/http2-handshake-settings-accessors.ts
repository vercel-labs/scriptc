// performServerHandshake copies the settings record the way Node's
// initializeOptions does: its own enumerable keys are read through property
// accesses, so an accessor runs once and the value it answers is what the
// session advertises. A record written inline and one returned by a call
// behave the same.
import * as http2 from "node:http2";
import * as tls from "node:tls";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const lines: string[] = [];
let inlineReads = 0;
let callReads = 0;

function pair(label: string, settings: object): Promise<void> {
  return new Promise((resolve) => {
    const out: string[] = [];
    let acked = false;
    let client: http2.ClientHttp2Session | null = null;
    const server = tls.createServer({ key, cert, ALPNProtocols: ["h2"] }, (socket) => {
      const session = http2.performServerHandshake(socket, { settings });
      session.on("localSettings", (s) => {
        out.push(
          `${label} acked mcs ${String(s.maxConcurrentStreams)} frame ${String(s.maxFrameSize)} window ${String(s.initialWindowSize)}`,
        );
        acked = true;
      });
      session.on("stream", (stream) => {
        stream.on("error", () => {});
      });
      session.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => {
      client = http2.connect(
        `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
        { rejectUnauthorized: false },
      );
      client.on("remoteSettings", (s) => {
        out.push(
          `${label} remote mcs ${String(s.maxConcurrentStreams)} frame ${String(s.maxFrameSize)} window ${String(s.initialWindowSize)}`,
        );
      });
      client.on("error", () => {});
    });
    const finish = (): void => {
      if (!acked) {
        setTimeout(finish, 20);
        return;
      }
      setTimeout(() => {
        if (client !== null) client.destroy();
        server.close(() => {
          for (const line of out) lines.push(line);
          resolve();
        });
      }, 100);
    };
    finish();
  });
}

await pair(
  "inline",
  {
    get maxFrameSize() {
      inlineReads += 1;
      return 32768;
    },
  },
);

const makeSettings = (): object => ({
  maxConcurrentStreams: 3,
  get initialWindowSize() {
    callReads += 1;
    return 1048576;
  },
});
await pair("call", makeSettings());

lines.push(`inline reads ${inlineReads}`);
lines.push(`call reads ${callReads}`);
for (const line of lines.sort()) console.log(line);
