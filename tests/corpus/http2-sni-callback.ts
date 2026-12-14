import * as http2 from "node:http2";
import * as tls from "node:tls";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");

const server = http2.createSecureServer({
  allowHTTP1: true,
  cert,
  key,
  SNICallback: (servername: string, cb: (err: Error | null, ctx?: tls.SecureContext) => void) => {
    lines.push(`sni ${servername}`);
    cb(null, tls.createSecureContext({ key, cert }));
  },
});
server.on("stream", (stream: http2.ServerHttp2Stream) => {
  stream.respond({ ":status": 200 });
  stream.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`https://localhost:${(server.address() as AddressInfo).port}`, {
    ca: readFileSync("tests/fixtures/server/certs/ca.pem"),
  });
  const request = client.request({ ":path": "/" });
  request.on("response", (headers: http2.IncomingHttpHeaders) => {
    lines.push(`status ${headers[":status"]}`);
  });
  request.on("end", () => client.close());
  request.resume();
  request.end();
  client.on("close", () => {
    server.close(() => {
      for (const line of lines) console.log(line);
    });
  });
});
