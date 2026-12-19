// session.setTimeout(0) disables the session timeout, including the
// server.timeout it inherited: Node keeps one socket timeout per session, so
// a later setTimeout(0) also stops the server-level timer. An idle client
// must produce no session 'timeout' event after that call.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

let timedOut = false;
const server = http2.createServer();
server.timeout = 120;
server.on("session", (session) => {
  session.setTimeout(0);
  session.on("timeout", () => {
    timedOut = true;
  });
});
server.on("stream", () => {});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  // Past the 120 ms server.timeout: with setTimeout(0) in effect the session
  // must not fire 'timeout'. Print before teardown so close ordering does
  // not enter the row.
  setTimeout(() => {
    console.log(`timeout=${timedOut}`);
    client.destroy();
    server.close();
  }, 300);
});
