// An array written to a header through an alias is the live member: both the
// element read req.headers[name] and the property read answer that same array
// afterwards, as in Node. A string write and a later array write replace the
// member in place.

import { createServer, request } from "node:http";

interface HeaderAlias {
  [name: string]: string | string[] | undefined;
}

const server = createServer((incoming, outgoing) => {
  const alias: HeaderAlias = incoming.headers;
  alias["xarr"] = ["a", "b"];
  console.log("elem", JSON.stringify(incoming.headers["xarr"] ?? null));
  console.log("prop", JSON.stringify(incoming.headers.xarr ?? null));
  console.log("identity", incoming.headers.xarr === alias["xarr"]);
  alias["xstr"] = "one";
  console.log("str", JSON.stringify(incoming.headers["xstr"] ?? null));
  alias["xarr"] = ["c"];
  console.log("rewritten", JSON.stringify(incoming.headers["xarr"] ?? null));
  delete alias["xarr"];
  console.log("deleted", JSON.stringify(incoming.headers["xarr"] ?? null));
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
