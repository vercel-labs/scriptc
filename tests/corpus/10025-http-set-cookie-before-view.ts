// Reading set-cookie before anything else touches the headers object keeps
// one live array: the parsed lines are promoted into the object, every read
// answers that array, a spread keeps the same reference, and in-place
// redaction through the spread is visible on req.headers. A request without
// set-cookie answers undefined, not an empty array.

import { createServer } from "node:http";
import * as net from "node:net";

const server = createServer((incoming, outgoing) => {
  if (incoming.url === "/missing") {
    console.log("missing", JSON.stringify(incoming.headers["set-cookie"] ?? null));
    outgoing.end("missing-ok");
    return;
  }
  const key = "set-cookie";
  const computed = incoming.headers[key];
  console.log("computed", JSON.stringify(computed ?? null));
  const first = incoming.headers["set-cookie"];
  console.log("first", JSON.stringify(first ?? null));
  console.log("identity", first === incoming.headers["set-cookie"]);
  const snapshot = { ...incoming.headers };
  console.log("snapshot-identity", snapshot["set-cookie"] === incoming.headers["set-cookie"]);
  const cookies = snapshot["set-cookie"];
  if (Array.isArray(cookies)) {
    cookies.splice(0, 1);
  }
  console.log("after", JSON.stringify(incoming.headers["set-cookie"] ?? null));
  outgoing.end("done");
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const socket = net.connect({ port, host: "127.0.0.1" }, () => {
    socket.write(
      "GET /a HTTP/1.1\r\nHost: x\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\n\r\n",
    );
    socket.write("GET /missing HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
  });
  let reply = "";
  socket.on("data", (c: Buffer) => {
    reply += c.toString();
  });
  socket.on("end", () => {
    console.log("responses", reply.split("\r\n").filter((l) => l.startsWith("HTTP/")).length);
    server.close();
  });
  socket.on("error", (e) => {
    console.log("error", (e as NodeJS.ErrnoException).code);
    server.close();
  });
});
