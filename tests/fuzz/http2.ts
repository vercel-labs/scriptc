// The HTTP/2 server under test: frames and HPACK blocks read off the socket, which a raw client damages
// (scripts/fuzz-http.mjs) because no HTTP/2 client would compose them. It prints "listening <port>" and answers
// every request with 200, which is how the driver probes it between batches.
import * as http2 from "node:http2";

export function serve(port: number): void {
  const server = http2.createServer((req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => {
    res.setHeader("content-type", "text/plain");
    res.end("ok");
  });
  server.on("sessionError", () => {});
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    console.log("listening", address !== null && typeof address === "object" ? address.port : 0);
  });
}
