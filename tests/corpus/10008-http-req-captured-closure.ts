// A request handler's closure captures the IncomingMessage it was given and
// runs from a timer after the handler returns: the closure's environment
// keeps the message node's trace entry, and the compiled module must define
// that entry (the trace stub) rather than only name it.
import { createServer, get, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const describe = (): string => `method=${req.method} url=${req.url}`;
  setTimeout(() => {
    res.end(`deferred ${describe()}`);
  }, 5);
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  get({ host: "127.0.0.1", port, path: "/widget" }, (res) => {
    let body = "";
    res.on("data", (c: Buffer) => {
      body += c.toString("utf8");
    });
    res.on("end", () => {
      console.log(body);
      server.close(() => console.log("closed"));
    });
  });
});
