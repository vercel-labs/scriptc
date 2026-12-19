// Outgoing header operations are case-insensitive, as in Node: setHeader
// overrides a differently-cased stored name, removeHeader removes one, and
// getHeader/hasHeader find it. The wire head must not carry the removed
// headers and must carry the override.

import { createServer, request } from "node:http";

const server = createServer((incoming, response) => {
  response.setHeader("Server", "custom");
  response.setHeader("Set-Cookie", ["a=1", "b=2"]);
  response.setHeader("X-Token", "one");
  console.log("get", JSON.stringify(response.getHeader("x-token")), JSON.stringify(response.getHeader("SERVER")));
  console.log("has", response.hasHeader("x-TOKEN"), response.hasHeader("set-cookie"));
  response.setHeader("server", "overridden");
  response.removeHeader("SET-COOKIE");
  response.removeHeader("x-token");
  response.setHeader("X-Added", "yes");
  console.log(
    "names",
    JSON.stringify(response.getHeaderNames()),
    JSON.stringify(response.getHeader("Server")),
    response.hasHeader("set-cookie"),
  );
  response.end("done");
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const outbound = request({ hostname: "127.0.0.1", port, path: "/" }, (reply) => {
    let body = "";
    reply.on("data", (c: Buffer) => {
      body += c.toString();
    });
    reply.on("end", () => {
      console.log("status", reply.statusCode);
      console.log("wire-server", JSON.stringify(reply.headers["server"] ?? null));
      console.log("wire-x-added", JSON.stringify(reply.headers["x-added"] ?? null));
      console.log("wire-cookie", JSON.stringify(reply.headers["set-cookie"] ?? null));
      console.log("wire-token", JSON.stringify(reply.headers["x-token"] ?? null));
      const raw: string[][] = [];
      for (let i = 0; i + 1 < reply.rawHeaders.length; i += 2) {
        const name = reply.rawHeaders[i].toLowerCase();
        if (name === "server" || name === "x-added" || name === "set-cookie" || name === "x-token") {
          raw.push([reply.rawHeaders[i], reply.rawHeaders[i + 1]]);
        }
      }
      console.log("raw", JSON.stringify(raw));
      console.log("body", body);
      server.close();
    });
  });
  outbound.end();
});
