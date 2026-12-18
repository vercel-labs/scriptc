// A single SETTINGS frame that both raises maxConcurrentStreams and lowers
// initialWindowSize must apply the window change before it releases the
// requests the old limit held back (RFC 9113 6.9.2: a changed initial window
// applies to every existing stream, the pending ones included). The released
// POST goes out as HEADERS, but it may send no DATA past the new allowance:
// the frame lowers the window to zero, so the server receives no body bytes.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
let dataTotal = 0;

const server = http2.createServer();
server.on("session", (session) => {
  session.on("error", () => {});
  // the peer refuses all streams until the combined frame below
  session.settings({ maxConcurrentStreams: 0 });
  setTimeout(() => {
    // one frame: the limit rises, the stream window falls to zero
    session.settings({ maxConcurrentStreams: 1, initialWindowSize: 0 });
  }, 100);
});
server.on("stream", (stream, headers) => {
  lines.push(`server stream ${String(headers[":path"])}`);
  stream.on("data", (chunk: Buffer) => {
    dataTotal += chunk.length;
  });
  stream.on("error", () => {});
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
const client = http2.connect(`http://127.0.0.1:${port}`);
client.on("error", () => {});
let issued = false;
client.on("remoteSettings", (settings) => {
  if (settings.maxConcurrentStreams !== 0 || issued) return;
  issued = true;
  // held back by the zero limit; its body waits for the combined frame
  const request = client.request({ ":path": "/post", ":method": "POST" });
  request.on("error", () => {});
  request.write("x".repeat(200));
  request.end();
});

await new Promise<void>((resolve) => {
  const done = (): void => {
    clearTimeout(fallback);
    resolve();
  };
  // a request whose body still waits on a zero window cannot finish, so the
  // graceful close is not the exit; the watchdog only unblocks the scenario
  const fallback = setTimeout(done, 1500);
  setTimeout(() => {
    lines.push(`server data total=${dataTotal}`);
    client.destroy();
    server.close(done);
  }, 400);
});

for (const line of lines.sort()) console.log(line);
