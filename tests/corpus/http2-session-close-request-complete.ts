// session.close() while a request body is still arriving: the message is not
// complete yet, and complete must keep saying so until its stream finishes.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer((req, res) => {
  req.on("error", () => {});
  const session = req.stream.session;
  let closed = false;
  req.on("data", () => {
    if (!closed) {
      closed = true;
      session.close();
      lines.push(`after close complete=${req.complete}`);
    }
  });
  req.on("end", () => lines.push(`end complete=${req.complete}`));
  req.on("close", () => {
    lines.push(`close complete=${req.complete}`);
    setTimeout(() => {
      server.close(() => {
        for (const line of lines.sort()) console.log(line);
      });
    }, 50);
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
client.on("error", () => {});
const req = client.request({ ":path": "/body", ":method": "POST" });
req.on("error", () => {});
req.end("chunk-one");
setTimeout(() => req.write("chunk-two"), 60);
setTimeout(() => client.destroy(), 400);
