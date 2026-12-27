// A Set-Cookie array a program assigns to req.headers is the live member:
// reading it back returns that same array, so in-place redaction (splice,
// push) is visible on the next req.headers["set-cookie"] read, as in Node.

import { createServer, request } from "node:http";

const server = createServer((incoming, outgoing) => {
  incoming.headers["set-cookie"] = ["a=1; HttpOnly", "b=2", "c=3"];
  const cookies = incoming.headers["set-cookie"];
  console.log("assigned", JSON.stringify(cookies ?? null));
  console.log("identity", cookies === incoming.headers["set-cookie"]);
  if (cookies !== undefined) {
    cookies.splice(0, 1);
    cookies.push("d=4");
  }
  console.log("after", JSON.stringify(incoming.headers["set-cookie"] ?? null));
  outgoing.writeHead(200);
  outgoing.end("done");
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const outbound = request({ hostname: "127.0.0.1", port, path: "/" }, (response) => {
    let body = "";
    response.on("data", (c: Buffer) => {
      body += c.toString();
    });
    response.on("end", () => {
      console.log("response", response.statusCode, body);
      server.close();
    });
  });
  outbound.end();
});
