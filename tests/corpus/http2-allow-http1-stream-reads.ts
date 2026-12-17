// On an allowHTTP1 server an HTTP/1.1 request has no backing HTTP/2
// stream: plain req.stream and res.stream reads, presence tests, bindings
// and an untyped 'in' test see the member absent (Node's value), a default falls
// through, and an optional call answers undefined, while consuming the
// absent stream throws JS's member TypeError. An HTTP/2 request sees the
// stream on every one of those reads, and an optional call answers the
// method's value.
import * as fs from "node:fs";
import * as http2 from "node:http2";
import * as https from "node:https";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem", "utf8");

function hasStream(value: any): boolean {
  return "stream" in value;
}

function describe(req: http2.Http2ServerRequest, prefix: string): void {
  lines.push(`${prefix} presence ${req.stream ? "stream" : "none"}`);
  const bound = req.stream;
  lines.push(`${prefix} binding ${bound === undefined ? "undefined" : "stream"}`);
  const fallback: unknown = req.stream ?? "fallback";
  lines.push(`${prefix} nullish ${fallback === "fallback" ? "fallback" : "stream"}`);
}

function describeResponse(res: http2.Http2ServerResponse, prefix: string): void {
  lines.push(`${prefix} response presence ${res.stream ? "stream" : "none"}`);
  const bound = res.stream;
  lines.push(`${prefix} response binding ${bound === undefined ? "undefined" : "stream"}`);
  const fallback: unknown = res.stream ?? "fallback";
  lines.push(`${prefix} response nullish ${fallback === "fallback" ? "fallback" : "stream"}`);
  lines.push(`${prefix} response in ${hasStream(res)}`);
  const encoded = res.stream?.setEncoding("utf8");
  lines.push(`${prefix} response chain ${encoded === undefined ? "undefined" : encoded === res.stream ? "stream" : "other"}`);
  let reads = 0;
  const current = (): http2.Http2ServerResponse => {
    reads += 1;
    return res;
  };
  const chainedId = current().stream?.setEncoding("utf8").id;
  lines.push(`${prefix} response chained ${chainedId === undefined ? "undefined" : "id"} ${reads}`);
}

await new Promise<void>((resolve) => {
  const server = http2.createSecureServer({ allowHTTP1: true, key, cert });
  server.on("request", (req, res) => {
    describe(req, "h1");
    describeResponse(res, "h1");
    try {
      const bound = req.stream;
      bound.respond({ ":status": 200 });
      lines.push("h1 consume no-throw");
    } catch (error) {
      const failure = error as Error;
      lines.push(`h1 consume ${failure.name}: ${failure.message}`);
    }
    try {
      const bound = res.stream;
      bound.respond({ ":status": 200 });
      lines.push("h1 response consume no-throw");
    } catch (error) {
      const failure = error as Error;
      lines.push(`h1 response consume ${failure.name}: ${failure.message}`);
    }
    try {
      res.stream.respond({ ":status": 200 });
      lines.push("h1 response direct consume no-throw");
    } catch (error) {
      const failure = error as Error;
      lines.push(`h1 response direct consume ${failure.name}: ${failure.message}`);
    }
    res.stream?.respond({ ":status": 200 });
    lines.push("h1 response optional consume returned");
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const request = https.request(
      {
        host: "127.0.0.1",
        servername: "localhost",
        port: (server.address() as AddressInfo).port,
        path: "/",
        method: "GET",
        ca,
        headers: { connection: "close" },
      },
      (response) => {
        response.resume();
        response.on("end", () => {
          server.close(() => resolve());
        });
      },
    );
    request.on("error", () => {
      server.close(() => resolve());
    });
    request.end();
  });
});

await new Promise<void>((resolve) => {
  const server = http2.createServer();
  server.on("request", (req, res) => {
    describe(req, "h2");
    describeResponse(res, "h2");
    lines.push(`h2 response identity ${res.stream === req.stream}`);
    res.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const request = client.request({ ":path": "/" });
    request.resume();
    request.on("end", () => {
      client.close(() => {
        server.close(() => resolve());
      });
    });
    request.end();
  });
});

for (const line of lines.sort()) console.log(line);
