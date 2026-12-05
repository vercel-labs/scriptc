// A for-of member target on IncomingMessage headers is the same write plain
// assignment makes: later reads see the assigned value, not the parsed one.
import { createServer, request } from "node:http";

const server = createServer((req, res) => {
  for (req.headers["x-identity"] of ["trusted-value"]) {
  }
  console.log("seen", req.headers["x-identity"]);
  res.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const client = request(
    { host: "127.0.0.1", port, headers: { "x-identity": "attacker" } },
    (response) => {
      response.resume();
      response.on("end", () => server.close(() => console.log("closed")));
    },
  );
  client.end();
});
