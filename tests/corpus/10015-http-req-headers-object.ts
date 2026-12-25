// IncomingMessage.headers object semantics: identity, key order, the object
// as a plain data view (spread/JSON), duplicate joining, set-cookie arrays,
// and writes/deletes through the object and its aliases.

import { createServer, request } from "node:http";

const server = createServer((incoming, outgoing) => {
  const headers = incoming.headers;
  console.log("identity", headers === incoming.headers);
  console.log("keys", JSON.stringify(Object.keys(headers)));
  console.log("dup", JSON.stringify(headers["x-dup"]));
  console.log("cookie", JSON.stringify(headers["set-cookie"]));
  console.log("has", "x-dup" in headers, "missing" in headers);
  const spread: Record<string, unknown> = { ...headers };
  delete spread["host"];
  delete spread["connection"];
  console.log("spread", JSON.stringify(spread));
  console.log("json", JSON.stringify(headers) === JSON.stringify({ ...headers }));
  headers["x-added"] = "one";
  console.log("added", headers["x-added"], incoming.headers["x-added"]);
  const alias = incoming.headers;
  alias["x-alias"] = "two";
  console.log("alias", incoming.headers["x-alias"]);
  delete headers["x-dup"];
  console.log("deleted", "x-dup" in headers, headers["x-dup"] === undefined);
  console.log(
    "raw-kept",
    incoming.rawHeaders.includes("x-dup"),
    incoming.rawHeaders.includes("a"),
  );
  outgoing.writeHead(200);
  outgoing.end("done");
});

server.listen(0, () => {
  const port = server.address().port;
  const outbound = request({ hostname: "127.0.0.1", port, path: "/" }, (response) => {
    response.resume();
    response.on("end", () => server.close());
  });
  outbound.setHeader("x-dup", ["a", "b"]);
  outbound.setHeader("set-cookie", ["a=1", "b=2"]);
  outbound.end();
});
