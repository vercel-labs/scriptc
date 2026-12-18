// An assigned array on any header (not only set-cookie) is the live member:
// reading it back returns that same array, so in-place push/splice is
// visible on the next element and property read, as in Node.

import { createServer, request } from "node:http";

const server = createServer((incoming, outgoing) => {
  incoming.headers["xmany"] = ["a", "b"];
  const element = incoming.headers["xmany"];
  const property = incoming.headers.xmany;
  console.log("assigned", JSON.stringify(element ?? null));
  console.log("identity", element === property);
  if (Array.isArray(element)) {
    element.push("c");
    element.splice(0, 1);
  }
  console.log("after", JSON.stringify(incoming.headers["xmany"] ?? null));
  console.log("after-prop", JSON.stringify(incoming.headers.xmany ?? null));
  const key = "xmany";
  const dynamic = incoming.headers[key];
  console.log("dynamic", JSON.stringify(dynamic ?? null), "identity", dynamic === incoming.headers[key]);
  if (Array.isArray(dynamic)) {
    dynamic.push("d");
  }
  console.log("after-dynamic", JSON.stringify(incoming.headers[key] ?? null));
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
