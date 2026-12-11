// A server-only fixture for the peer-FIN exit row: the harness connects a
// raw net peer, sends the HTTP/2 preface and its FIN (no streams, no GOAWAY),
// and expects the process to exit promptly once the session is released.
// Without a session close the server never stops listening and a 60 s idle
// timer would hold the process.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const server = http2.createServer();
server.timeout = 60_000;
server.on("session", (s) => {
  s.setTimeout(60_000);
  s.on("close", () => {
    console.log("session closed");
    server.close(() => console.log("server closed"));
  });
});
server.listen(0, "127.0.0.1", () => {
  console.log(`PORT ${(server.address() as AddressInfo).port}`);
});
