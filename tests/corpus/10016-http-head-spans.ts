// A request head may arrive in several reads: the parser validates the bytes
// it has and consumes a completed head in one walk, with the request line and
// every field handed over as spans. Arrival case stays in rawHeaders, values
// trim their surrounding OWS, an empty value is "", and duplicate names keep
// per-line order in headersDistinct.
import * as http from "node:http";
import * as net from "node:net";

const server = http.createServer((req, res) => {
  console.log("method", req.method, "url", req.url);
  console.log("raw", JSON.stringify(req.rawHeaders));
  console.log("mixed", JSON.stringify(req.headersDistinct["x-mixed"] ?? null));
  console.log("pad", JSON.stringify(req.headers["x-pad"] ?? null));
  console.log("empty", JSON.stringify(req.headers["x-empty"] ?? null));
  console.log("dup", JSON.stringify(req.headersDistinct["x-dup"] ?? null));
  res.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const s = net.connect({ port, host: "127.0.0.1" }, () => {
    s.write("GET /h?q=1 HTTP/1.1\r\nHost: x\r\nX-Mi");
    setTimeout(() => {
      s.write(
        "xed:  A  \r\nX-Pad:\t padded \t\r\nX-Empty:\r\nX-Dup: one\r\nx-dup: two\r\nConnection: close\r\n\r\n",
      );
    }, 10);
  });
  let body = "";
  s.on("data", (c: Buffer) => {
    body += c.toString();
  });
  s.on("end", () => {
    console.log("response", JSON.stringify(body.split("\r\n")[0]));
    server.close();
  });
  s.on("error", (e: NodeJS.ErrnoException) => {
    console.log("error", e.code);
    server.close();
  });
});
