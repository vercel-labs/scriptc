// for await over a request body interrupted by req.destroy(error): the
// iterator rejects with that error, code included, as Node's stream destroy
// does, not with ERR_STREAM_PREMATURE_CLOSE. A destroy without an error is
// still the premature close. Strict ping-pong: one exchange.
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

const readBody = async (req: IncomingMessage): Promise<void> => {
  try {
    let body = "";
    for await (const chunk of req) {
      body += (chunk as Buffer).toString("utf8");
    }
    console.log(`completed: ${JSON.stringify(body)}`);
  } catch (err) {
    const caught = err as Error & { code?: string };
    console.log(`rejected: ${caught.message} code: ${caught.code}`);
  }
};

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const failure = new Error("custom boom");
  (failure as Error & { code?: string }).code = "ECUSTOM";
  setTimeout(() => req.destroy(failure), 20);
  void readBody(req).then(() => res.end("x"));
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const req = request(
    { port: address.port, path: "/iterate", method: "POST" },
    (res: IncomingMessage) => res.resume()
  );
  req.on("error", () => {});
  req.write("abc");
  setTimeout(() => {
    try {
      req.end();
    } catch {
      /* the server already destroyed the request */
    }
  }, 100);
  setTimeout(() => {
    server.close(() => console.log("closed"));
  }, 200);
});
