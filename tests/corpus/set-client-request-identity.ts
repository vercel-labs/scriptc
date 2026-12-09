// A Set of http ClientRequests keys by object identity: duplicates collapse,
// has/delete follow the same request, and a later request is a new entry.
import { createServer, request } from "node:http";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";

const requests = new Set<ClientRequest>();

const server = createServer((_req: IncomingMessage, res: ServerResponse) => {
  res.end("ok");
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");

  const first: ClientRequest = request({ port: address.port, path: "/" }, (res: IncomingMessage) => {
    res.resume();
    res.on("end", () => {
      console.log(`first done size=${requests.size}`);
      requests.delete(first);
      console.log(`first deleted size=${requests.size} has=${requests.has(first)}`);

      const second: ClientRequest = request(
        { port: address.port, path: "/" },
        (res2: IncomingMessage) => {
          res2.resume();
          res2.on("end", () => {
            requests.add(second);
            requests.add(second);
            console.log(`second size=${requests.size} has=${requests.has(second)}`);
            console.log(`second delete=${requests.delete(second)} size=${requests.size}`);
            server.close(() => console.log("closed"));
          });
        },
      );
      requests.add(second);
      second.end();
    });
  });
  requests.add(first);
  requests.add(first);
  console.log(`first added size=${requests.size} has=${requests.has(first)}`);
  first.end();
});
