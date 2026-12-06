// A peer's NO_ERROR GOAWAY stops server.timeout forwarding but not the
// session's own socket timeout: with the upload stream still open Node
// 24.22.1 emits the session 'timeout' event, and no server 'timeout'. The
// Darwin runtime-loop timer must stay armed and refreshed after the GOAWAY
// reply (only a local close drops the server-level forwarding), so the row
// pins Node's `client close | session timeout` ordering for both platforms.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer();
server.timeout = 120;
server.on("session", (s) => {
  s.on("timeout", () => lines.push("session timeout"));
  s.on("close", () => lines.push("session close"));
});
server.on("timeout", () => lines.push("server timeout"));
server.on("stream", (stream) => stream.on("data", () => {}));
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  const req = client.request({ ":method": "POST", ":path": "/" });
  req.on("error", () => {});
  req.write("x");
  setTimeout(() => {
    lines.push("client close");
    client.close();
  }, 30);
  setTimeout(() => {
    client.destroy();
    server.close(() => {
      console.log(lines.sort().join("|"));
    });
  }, 300);
});
