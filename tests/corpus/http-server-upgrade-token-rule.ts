// The server decides "upgrade" from the Connection header the way Node's
// parser does: a comma-separated token list, each token compared
// case-insensitively and exactly, and the Upgrade header must be present.
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

let label = "";
const events: string[] = [];
const server = http.createServer((req, res) => {
  events.push(label + "=request");
  res.end("ok");
});
server.on("upgrade", (req, socket) => {
  events.push(label + "=upgrade");
  if (socket.writable) socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
});
server.on("error", () => {});

const cases: { name: string; connection: string; upgrade?: string }[] = [
  { name: "plain", connection: "upgrade", upgrade: "websocket" },
  { name: "list", connection: "keep-alive, upgrade", upgrade: "websocket" },
  { name: "xupgrade", connection: "xupgrade", upgrade: "websocket" },
  { name: "upgradex", connection: "upgradex", upgrade: "websocket" },
  { name: "upper", connection: "UPGRADE", upgrade: "websocket" },
  { name: "spaces", connection: " keep-alive , upgrade ", upgrade: "websocket" },
  { name: "empty-token", connection: "upgrade,,keep-alive", upgrade: "websocket" },
  { name: "no-upgrade-header", connection: "upgrade" },
  { name: "keep-alive-only", connection: "keep-alive", upgrade: "websocket" },
];

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  let index = 0;
  const next = (): void => {
    if (index >= cases.length) {
      console.log("events", events.join(" "));
      reuseProbe("notclose", "GET /a HTTP/1.1\r\nHost: x\r\nConnection: notclose\r\n\r\n", 2, () => {
        reuseProbe(
          "keepalivex-1.0",
          "GET /b HTTP/1.0\r\nHost: x\r\nConnection: keep-alivex\r\n\r\n",
          2,
          () => server.close(),
        );
      });
      return;
    }
    const test = cases[index++]!;
    label = test.name;
    const sock = net.connect(port, "127.0.0.1");
    sock.on("connect", () => {
      let head = "GET /" + test.name + " HTTP/1.1\r\nHost: x\r\nConnection: " + test.connection + "\r\n";
      if (test.upgrade !== undefined) head += "Upgrade: " + test.upgrade + "\r\n";
      sock.write(head + "\r\n");
    });
    sock.on("data", () => {});
    sock.on("error", () => {});
    sock.on("close", () => {});
    setTimeout(() => { sock.destroy(); next(); }, 60);
  };
  next();
});

// The same token rule governs connection reuse: "notclose" is not the close
// token (HTTP/1.1 stays open) and "keep-alivex" is not the keep-alive token
// (an HTTP/1.0 connection closes after the response).
function reuseProbe(label2: string, head: string, count: number, done: () => void): void {
  const sock = net.connect(server.address()!.port as number, "127.0.0.1");
  let responses = 0;
  let reply = "";
  sock.on("connect", () => {
    sock.write(head);
    setTimeout(() => {
      if (responses < count) sock.write(head);
    }, 40);
  });
  sock.on("data", (chunk: Buffer) => {
    if (chunk.toString("latin1").startsWith("HTTP/")) responses += 1;
  });
  sock.on("error", () => {});
  setTimeout(() => {
    console.log(label2, responses);
    sock.destroy();
    done();
  }, 200);
}
