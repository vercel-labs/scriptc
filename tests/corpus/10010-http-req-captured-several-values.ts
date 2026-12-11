// One closure captures the request alongside a string, a number and an
// object: every reference row of its environment table carries its own
// trace entry, and the request row names the per-module stub.
import { createServer, get, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Ctx = { tag: string; count: number };

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const label = "multi";
  const count = 3;
  const ctx: Ctx = { tag: "context", count };
  const render = (): string => `${label}/${count}/${ctx.tag}:${ctx.count}:${req.url}`;
  res.end(render());
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  get({ host: "127.0.0.1", port, path: "/several" }, (res) => {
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
