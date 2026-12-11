// A header name longer than any internal lookup buffer, sent in mixed case:
// the read must lowercase it without a size limit and answer the value (Node
// treats header names case-insensitively). A name past the old 128-byte stack
// copy used to answer undefined and crash the compiled program when used.

import { createServer } from "node:http";
import * as net from "node:net";

const name = "X-" + "Mixed-Case-Long-Header-".repeat(8) + "Value";
const lower = name.toLowerCase();

const server = createServer((incoming, outgoing) => {
  const mixed = incoming.headers[name];
  console.log("mixed", JSON.stringify(mixed ?? null));
  console.log("lower", JSON.stringify(incoming.headers[lower] ?? null));
  console.log("length", typeof mixed === "string" ? mixed.length : -1);
  console.log("same", mixed === incoming.headers[lower]);
  outgoing.writeHead(200);
  outgoing.end("done");
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const socket = net.connect({ port, host: "127.0.0.1" }, () => {
    socket.write(`GET / HTTP/1.1\r\nHost: x\r\n${name}: long-value\r\nConnection: close\r\n\r\n`);
  });
  let reply = "";
  socket.on("data", (c: Buffer) => {
    reply += c.toString();
  });
  socket.on("end", () => {
    console.log("response", JSON.stringify(reply.split("\r\n")[0]));
    server.close();
  });
  socket.on("error", (e) => {
    console.log("error", (e as NodeJS.ErrnoException).code);
    server.close();
  });
});
