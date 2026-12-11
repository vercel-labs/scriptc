// A peer that ends its socket with no open streams releases the server
// session promptly (Node's socket-end/kMaybeDestroy): the session and its
// socket are gone, with no idle timeout left to hold them. A raw net peer
// sends the HTTP/2 preface and then its FIN, so no GOAWAY or stream exists.
import * as http2 from "node:http2";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
let session: http2.ServerHttp2Session | undefined;
const server = http2.createServer();
server.timeout = 60_000;
server.on("session", (s) => {
  session = s;
  s.setTimeout(60_000);
  s.on("timeout", () => lines.push("session timeout"));
  s.on("close", () => lines.push("session close"));
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const peer = net.connect(port, "127.0.0.1", () => {
    peer.write("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n");
    setTimeout(() => peer.end(), 30);
  });
  peer.on("error", () => {});
  setTimeout(() => {
    lines.push(`destroyed=${session?.destroyed === true}`);
    peer.destroy();
    server.close(() => {
      console.log(lines.sort().join("|"));
    });
  }, 200);
});
