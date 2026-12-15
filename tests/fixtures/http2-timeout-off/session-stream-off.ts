// session.off/stream.off("timeout", cb) compile to their own timeout lists
// (not the net server's), and removing a listener that never fires is a
// no-op rather than a refusal.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
const server = http2.createServer();
let removed = 0;
server.on("session", (session) => {
  const cb = (): void => {};
  session.on("timeout", cb);
  session.off("timeout", cb);
  session.removeListener("timeout", cb);
  removed++;
});
server.on("stream", (stream) => {
  const cb = (): void => {};
  stream.on("timeout", cb);
  stream.off("timeout", cb);
  stream.removeListener("timeout", cb);
  removed++;
  stream.respond({ ":status": 200 });
  stream.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const client = http2.connect(`http://127.0.0.1:${port}`);
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.resume();
  request.on("end", () => {
    client.close();
    server.close(() => console.log("removed=" + removed));
  });
});
