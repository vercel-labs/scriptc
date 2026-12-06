// Disabling session.setTimeout with 0 must not consume the server.timeout
// the session inherited: re-enabling with a positive value restores the
// inherited server behaviour at the new deadline. With no server 'timeout'
// listener Node destroys the session there, after the session's own timeout.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const events: string[] = [];
const server = http2.createServer();
server.timeout = 120;
server.on("session", (session) => {
  session.on("timeout", () => events.push("session timeout"));
  session.on("close", () => events.push("session close"));
  session.setTimeout(0);
  setTimeout(() => session.setTimeout(60), 50);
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
