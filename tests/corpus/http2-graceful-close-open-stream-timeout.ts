// A graceful session.close() keeps the session's own setTimeout: with a
// stream still open Node 24.22.1 emits 'timeout' before the stream ends and
// the client sees 'end'. The server-level timeout stops forwarding on close,
// but the session timer must not be cleared (only destroy and a peer close
// drop it). The differential row pins that ordering against the native
// binary; a stream left open keeps the graceful close from finishing early.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer();
let session: http2.ServerHttp2Session | undefined;
server.on("session", (s) => {
  session = s;
  s.setTimeout(150);
  s.on("timeout", () => lines.push("session timeout"));
});
server.on("stream", (stream) => {
  stream.respond({ ":status": 200 });
  setTimeout(() => {
    lines.push("calling close");
    session?.close();
  }, 20);
  setTimeout(() => {
    lines.push("ending stream");
    stream.end("done");
  }, 700);
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.resume();
  request.on("end", () => {
    lines.push("client end");
    client.close();
    server.close(() => {
      for (const line of lines) console.log(line);
    });
  });
});
