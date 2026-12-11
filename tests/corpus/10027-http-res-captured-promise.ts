// A response captured by a promise callback's closure: the lifted callback
// keeps the ServerResponse in its environment-value table, which names the
// HTTP trace stub. The module must define that stub (the worker-emission path
// of scriptc 0.5.1 lost it and the backend rejected the IR). This program runs
// serial here; emit-module.test.ts pins the worker-range merge itself
// ("a worker range's http trace stubs are defined by the merging emitter").

import { createServer, request } from "node:http";

async function label(): Promise<string> {
  return "ok";
}

const server = createServer((incoming, outgoing) => {
  label()
    .then((text) => {
      outgoing.writeHead(200, { "Content-Type": "text/plain" });
      outgoing.end(text);
    })
    .catch((err: unknown) => {
      outgoing.writeHead(500, { "Content-Type": "text/plain" });
      outgoing.end(err instanceof Error ? err.message : String(err));
    });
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
