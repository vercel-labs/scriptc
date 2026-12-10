// A compatibility request drained with resume() has already ended when the
// program destroys it after its 'end' event; a later body iteration completes
// empty, as in Node. destroy() after 'end' must not turn an ended stream into
// ERR_STREAM_PREMATURE_CLOSE.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
const server = http2.createServer((req, _res) => {
  req.resume();
  req.on("end", () => {
    req.destroy();
    setTimeout(async () => {
      try {
        let body = "";
        for await (const chunk of req) body += chunk.toString();
        console.log("body=" + JSON.stringify(body));
      } catch (error) {
        console.log("error=" + String((error as NodeJS.ErrnoException).code));
      }
    }, 20);
  });
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const client = http2.connect(`http://127.0.0.1:${port}`);
  const request = client.request({ ":path": "/x", ":method": "POST" });
  request.on("error", () => {});
  request.resume();
  request.end("hello");
  setTimeout(() => {
    console.log("client done");
    process.exit(0);
  }, 400);
});
