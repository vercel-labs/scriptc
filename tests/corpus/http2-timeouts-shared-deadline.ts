// server.timeout and session.setTimeout share Node's one idle timer on a
// session: at a common deadline the server 'timeout' and the session
// 'timeout' each fire once, and an open stream's own timeout adds one more.
// Darwin's runtime-loop server timer must not also emit the session event
// when the session's own timer is armed, or the session event counts twice.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer();
server.timeout = 120;
server.on("session", (s) => {
  s.setTimeout(120);
  s.on("timeout", () => lines.push("session timeout"));
});
server.on("timeout", () => lines.push("server timeout"));
server.on("stream", (stream) => {
  stream.setTimeout(120);
  stream.on("timeout", () => lines.push("stream timeout"));
  stream.respond({ ":status": 200 });
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.resume();
  setTimeout(() => {
    client.destroy();
    server.close(() => {
      const counts = new Map<string, number>();
      for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
      for (const key of [...counts.keys()].sort()) console.log(`${key} x${counts.get(key)}`);
    });
  }, 300);
});
