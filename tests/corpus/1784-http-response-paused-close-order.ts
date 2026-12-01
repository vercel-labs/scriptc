import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

const server = createServer((_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200);
  res.write("a");
  setTimeout(() => {
    res.write("b");
    res.end();
  }, 30);
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const req = request({ port: address.port, path: "/" }, (res: IncomingMessage) => {
    res.on("end", () => console.log("end"));
    res.on("close", () => console.log(`close destroyed: ${res.destroyed}`));
    res.pause();
    setTimeout(() => {
      res.on("data", () => {});
      res.resume();
    }, 60);
    setTimeout(() => server.close(() => console.log("closed")), 150);
  });
  req.end();
});
