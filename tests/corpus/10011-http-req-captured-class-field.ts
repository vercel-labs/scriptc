// The handler stores a closure over the request in a class field: the
// field's function value keeps the environment table that names the request
// trace, and the module must define it.
import { createServer, get, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

class RouteHandler {
  readonly describe: () => string;

  constructor(req: IncomingMessage, label: string) {
    this.describe = () => `${label} ${req.method} ${req.url}`;
  }

  run(res: ServerResponse): void {
    res.end(this.describe());
  }
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  new RouteHandler(req, "field").run(res);
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  get({ host: "127.0.0.1", port, path: "/stored" }, (res) => {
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
