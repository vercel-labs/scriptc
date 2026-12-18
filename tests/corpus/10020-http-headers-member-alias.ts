// A header alias may declare a named optional member beside its index
// signature (interface H { host?: string; [name: string]: ... }). It is the
// same live headers object: sanitizing through it removes the secret from
// req.headers, as in Node.

import { createServer, request } from "node:http";

interface HeaderView {
  host?: string;
  [name: string]: string | string[] | undefined;
}

function sanitize(headers: HeaderView): void {
  delete headers["authorization"];
  delete headers["cookie"];
}

const server = createServer((incoming, outgoing) => {
  sanitize(incoming.headers);
  console.log(
    "after",
    JSON.stringify(incoming.headers["authorization"] ?? null),
    JSON.stringify(incoming.headers.cookie ?? null),
  );
  const alias: HeaderView = incoming.headers;
  alias["x-added"] = "1";
  console.log("added", JSON.stringify(incoming.headers["x-added"] ?? null));
  alias.host = "changed";
  console.log("host", JSON.stringify(incoming.headers.host ?? null));
  outgoing.writeHead(200);
  outgoing.end("done");
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const outbound = request(
    { hostname: "127.0.0.1", port, path: "/", headers: { authorization: "Bearer secret", cookie: "s=1" } },
    (response) => {
      let body = "";
      response.on("data", (c: Buffer) => {
        body += c.toString();
      });
      response.on("end", () => {
        console.log("response", response.statusCode, body);
        server.close();
      });
    },
  );
  outbound.end();
});
