// A respondWithFile over a FIFO answers on the stream instead of parking the
// event-loop thread on a writer that never arrives.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const fifo = process.argv[2];
const server = http2.createServer();
server.on("stream", (stream) => {
  stream.on("error", (error) => console.log("stream error", (error as NodeJS.ErrnoException).code));
  stream.respondWithFile(fifo, { ":status": 200 });
  setTimeout(() => console.log("next turn"), 0);
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const request = client.request({ ":path": "/" });
  request.on("error", (error) =>
    console.log("request error", (error as NodeJS.ErrnoException).code),
  );
  request.on("close", () => {
    console.log("request close", request.rstCode);
    client.close(() => server.close());
  });
  request.end();
});
