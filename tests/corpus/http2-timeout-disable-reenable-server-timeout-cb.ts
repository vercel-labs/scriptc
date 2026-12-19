// The callback overload reaches the server handler too: disable the
// inherited server.timeout with setTimeout(0), then setTimeout(ms, cb)
// makes the server 'timeout' event and the callback fire at the new
// deadline without consuming the forwarding on the disable.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const events: string[] = [];
const server = http2.createServer();
server.timeout = 120;
server.on("timeout", () => events.push("server timeout"));
server.on("session", (session) => {
  session.on("timeout", () => events.push("session timeout"));
  session.on("close", () => events.push("session close"));
  session.setTimeout(0);
  setTimeout(() => session.setTimeout(60, () => events.push("cb")), 50);
});
server.on("stream", () => {});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  setTimeout(() => {
    console.log(events.join("|") || "no events");
    client.destroy();
    server.close();
  }, 400);
});
