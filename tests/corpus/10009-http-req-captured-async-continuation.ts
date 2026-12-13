// An async handler captures the request in a closure created after its
// first await: the promise continuation's environment still traces the
// message node, so the stub must be emitted for the function that creates
// the closure, not only for the synchronous handler path.
import { createServer, get, IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const server = createServer(async (req: IncomingMessage, res) => {
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  const route = (): string => `${req.method} ${req.url}`;
  res.end(`async ${route()}`);
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  get({ host: "127.0.0.1", port, path: "/later" }, (res) => {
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
