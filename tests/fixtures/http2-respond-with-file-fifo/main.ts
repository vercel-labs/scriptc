// A respondWithFile over a FIFO does not park the event-loop thread waiting
// for a writer: the loop keeps turning, and the body streams once a writer
// connects.
import * as http2 from "node:http2";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";

const fifo = process.argv[2];
const server = http2.createServer();
server.on("stream", (stream) => {
  stream.on("error", (error) => console.log("stream error", (error as NodeJS.ErrnoException).code));
  stream.respondWithFile(fifo, { ":status": 200 });
  setTimeout(() => console.log("next turn"), 0);
  setTimeout(() => {
    spawn("/bin/sh", ["-c", `printf 'hello\\n' > '${fifo}'`], { stdio: "ignore" });
  }, 50);
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const request = client.request({ ":path": "/" });
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.on("error", (error) =>
    console.log("request error", (error as NodeJS.ErrnoException).code),
  );
  request.on("end", () => console.log(`body ${JSON.stringify(body)}`));
  request.on("close", () => {
    console.log("request close", request.rstCode);
    client.close(() => server.close());
  });
  request.end();
});
