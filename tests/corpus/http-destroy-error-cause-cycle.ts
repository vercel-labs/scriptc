// req.destroy(error) where the error captures the request itself: the error
// is reported once, and the message must be reclaimed afterwards. The retained error is dropped
// when the deferred event fires, so the request -> Error -> cause -> request
// cycle cannot outlive the message (the sanitized lane runs this under the
// runtime audit). Strict ping-pong: one exchange.
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  req.on("data", () => {});
  req.on("error", (err: Error) => console.log(`error: ${err.message}`));
  req.on("close", () => {
    console.log("close");
    res.end("x");
  });
  req.destroy(new Error("cycle", { cause: req }));
  console.log("after destroy");
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const req = request(
    { port: address.port, path: "/cycle", method: "POST" },
    (res: IncomingMessage) => res.resume()
  );
  req.on("error", () => {});
  req.end("payload");
  setTimeout(() => {
    server.close(() => console.log("closed"));
  }, 150);
});
