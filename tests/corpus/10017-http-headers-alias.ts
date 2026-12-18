// req.headers handed through an interface-typed alias is the SAME live
// headers object: sanitizing (deleting) through the alias must be visible
// through req.headers, as in Node. The alias type here is a locally declared
// index-signature interface, not the IncomingMessage property type.

import { createServer, request } from "node:http";

interface HeaderAlias {
  [name: string]: string | string[] | undefined;
}

function sanitize(headers: HeaderAlias): void {
  delete headers["authorization"];
  delete headers["cookie"];
}

function touch(headers: HeaderAlias): string {
  headers["x-from-parameter"] = "p";
  return JSON.stringify(headers["authorization"] ?? null);
}

const server = createServer((incoming, outgoing) => {
  sanitize(incoming.headers);
  console.log(
    "after-delete",
    JSON.stringify(incoming.headers["authorization"] ?? null),
    JSON.stringify(incoming.headers.cookie ?? null),
  );
  const alias: HeaderAlias = incoming.headers;
  alias["x-through-alias"] = "one";
  console.log("alias-add", JSON.stringify(incoming.headers["x-through-alias"] ?? null));
  console.log("parameter-read", touch(incoming.headers));
  console.log("parameter-add", JSON.stringify(incoming.headers["x-from-parameter"] ?? null));
  delete alias["x-through-alias"];
  console.log("alias-delete", "x-through-alias" in incoming.headers);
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
  outbound.setHeader("authorization", "Bearer secret");
  outbound.setHeader("cookie", "session=abc");
  outbound.end();
});
