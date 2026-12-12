// Breaking out of an HTTP/2 stream's `for await` iterator destroys the
// stream. Node sends RST_STREAM(CANCEL) then, even after session.goaway():
// goaway() only refuses new streams, so a destroyed stream still cancels the
// peer's side while other streams keep the connection alive. Reading the
// server's stream.rstCode before cleanup pins the RST.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

let breakRst: number | undefined;
const server = http2.createServer();
server.on("stream", (stream, headers) => {
  const path = headers[":path"];
  stream.respond({ ":status": 200 });
  if (path === "/break") {
    stream.write("x");
    stream.on("close", () => {
      breakRst = stream.rstCode;
    });
  }
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  // A second stream remains open: the connection must stay alive while the
  // broken stream is cancelled.
  const keep = client.request({ ":path": "/keep" });
  keep.on("error", () => {});
  keep.resume();
  const target = client.request({ ":path": "/break" });
  target.on("error", () => {});
  void (async () => {
    for await (const chunk of target) {
      void chunk;
      client.goaway();
      break;
    }
    setTimeout(() => {
      console.log(`break closed early=${breakRst !== undefined} rst=${String(breakRst)}`);
      keep.destroy();
      client.destroy();
      server.close();
    }, 200);
  })().catch((e) => console.log("ERR", (e as Error).message));
});
