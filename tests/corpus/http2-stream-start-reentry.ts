// A client stream.start subscriber that opens another request on the same
// session. The outer request's stream id is already assigned and its HEADERS
// submitted when the channel publishes, so the inner request takes the next
// id (Node: 1 then 3) and both complete — the outer stream is never reopened
// under the inner request's feet.
import * as http2 from "node:http2";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

const server = http2.createServer();
server.on("stream", (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
  lines.push(`stream ${headers[":path"] as string}`);
  stream.respond({ ":status": 200 });
  stream.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("connect", () => {
    let inner: http2.ClientHttp2Stream | undefined;
    let made = false;
    dc.subscribe("http2.client.stream.start", (msg: any) => {
      if (made) return;
      made = true;
      lines.push(`start ${msg.stream.id}`);
      inner = client.request({ ":path": "/inner" });
      lines.push(`inner ${inner.id}`);
    });
    const outer = client.request({ ":path": "/outer" });
    lines.push(`outer ${outer.id}`);
    outer.resume();
    outer.on("end", () => {
      const nested = inner;
      if (nested === undefined) return;
      nested.resume();
      nested.on("end", () => {
        setTimeout(() => {
          client.close();
          server.close(() => {
            console.log(lines.join("\n"));
            console.log("done");
          });
        }, 50);
      });
    });
  });
});
