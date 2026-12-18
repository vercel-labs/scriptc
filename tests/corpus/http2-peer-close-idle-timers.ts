// A peer-closed HTTP/2 session's idle timers must not keep the process
// alive: Node clears the socket's timeout when the session closes. On Darwin
// the server-level idle timeout, session.setTimeout and the stream's own
// timer ride the runtime timer loop, so each one must be cleared (and not
// re-armed) when the peer closes the socket, or the process waits out the
// timeout. The harness also pins the wall-clock exit; the sanitized lane's
// exit audit pins the session ref.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer();
server.timeout = 60_000;
server.on("session", (session) => {
  session.setTimeout(60_000);
  session.on("close", () => lines.push("session close"));
});
server.on("stream", (stream) => {
  stream.setTimeout(60_000);
  stream.respond({ ":status": 200 });
  stream.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.resume();
  request.on("end", () => {
    // The client closes its socket: the server's session hears 'close'.
    client.destroy();
    setTimeout(() => {
      server.close(() => {
        lines.push("closed");
        for (const line of lines) console.log(line);
      });
    }, 20);
  });
});
