// A respondWithFile whose file cannot be opened: the stream is destroyed with
// the filesystem error, so Node publishes { stream, error } on
// http2.server.stream.error with that error ahead of the stream's own
// 'error' event. The reset Node submits afterwards must not silence the
// publish.
import * as http2 from "node:http2";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
let streamRef: any = null;

dc.subscribe("http2.server.stream.error", (msg: any) => {
  const e = msg.error;
  lines.push(
    `publish keys=${Object.keys(msg).join(",")} same=${msg.stream === streamRef} error=${e.name}/${e.code}/${e.message}`,
  );
});

const server = http2.createServer();
server.on("stream", (stream: http2.ServerHttp2Stream) => {
  streamRef = stream;
  stream.on("error", (e: any) => lines.push(`error event ${e.name}/${e.code}/${e.message}`));
  stream.respondWithFile("scriptc-nonexistent-dir/x.txt", { ":status": 200 });
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const client = http2.connect(`http://127.0.0.1:${port}`);
  const req = client.request({ ":path": "/file" });
  req.on("error", (e: any) => lines.push(`client error ${e.code}`));
  req.resume();
  req.on("close", () => {
    setTimeout(() => {
      client.close();
      server.close(() => {
        console.log(lines.join("\n"));
        console.log("done");
      });
    }, 50);
  });
});
