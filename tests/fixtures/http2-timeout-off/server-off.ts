// server.off("timeout", cb) removes the listener the h2 server's
// server-level idle timer fires, so it must not run for a later idle
// session (and its captured data must not stay on the long-lived server).
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
const server = http2.createServer();
server.setTimeout(50);
let fired = 0;
const onTimeout = (_session: unknown): void => {
  fired++;
};
server.on("timeout", onTimeout);
server.off("timeout", onTimeout);
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("connect", () => {
    setTimeout(() => {
      console.log("fired=" + fired);
      client.close();
      server.close();
    }, 300);
  });
});
