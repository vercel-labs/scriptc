// A diagnostics-channel subscriber runs inside the stream's close, so it can
// re-enter the runtime while the close is being settled: it may destroy the
// session, destroy the stream, or throw. None of these may corrupt the
// session's stream bookkeeping (a settled stream stays in the vector and the
// teardown would retry it forever) or lose the stream's own 'close' event.
//
// Each mode runs against a server that resets the stream, so the client's
// close arrives from the peer. Node 24 prints the close publish, then the
// stream's 'close' event; a throwing subscriber surfaces through
// 'uncaughtException' and the program still finishes.
import * as http2 from "node:http2";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
let mode = "destroySession";
let closes = 0;

process.on("uncaughtException", (e: any) => {
  lines.push(`uncaught ${e.name}:${e.message}`);
});

dc.subscribe("http2.client.stream.close", (msg: any) => {
  closes++;
  lines.push(`close#${closes} mode=${mode}`);
  if (mode === "destroySession") msg.stream.session.destroy();
  else if (mode === "destroyStream") msg.stream.destroy();
  else if (mode === "throw") throw new Error("subscriber boom");
});

const server = http2.createServer();
server.on("stream", (stream: http2.ServerHttp2Stream) => {
  stream.on("error", () => {});
  stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
});

function runMode(session: http2.ClientHttp2Session, next: () => void): void {
  const req = session.request({ ":path": "/x" });
  req.on("error", () => {});
  req.on("close", () => {
    lines.push(`closed ${mode}`);
    setImmediate(next);
  });
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const first = http2.connect(`http://127.0.0.1:${port}`);
  mode = "destroySession";
  runMode(first, () => {
    // the first session was destroyed from the subscriber
    const second = http2.connect(`http://127.0.0.1:${port}`);
    mode = "destroyStream";
    runMode(second, () => {
      mode = "throw";
      runMode(second, () => {
        second.close();
        server.close(() => {
          console.log(lines.join("\n"));
          console.log("done");
        });
      });
    });
  });
});
