// A FIFO response whose descriptor lands at or above FD_SETSIZE. The
// readiness check must still make progress for such descriptors (select
// cannot watch them); the body must arrive and the response end.
import * as fs from "node:fs";
import * as http2 from "node:http2";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(join(tmpdir(), "h2-high-fd-"));
const fifo = join(dir, "pipe");
execFileSync("mkfifo", [fifo]);
// Hold enough descriptors that the response's source is at or above
// FD_SETSIZE.
const held: number[] = [];
for (let i = 0; i < 1100; i++) held.push(fs.openSync("/dev/null", "r"));
const server = http2.createServer();
server.on("stream", (stream) => {
  stream.on("error", () => {});
  stream.respondWithFile(fifo, { ":status": 200 });
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  let body = "";
  let ended = false;
  request.on("data", (chunk: Buffer) => {
    body += String(chunk);
  });
  request.on("end", () => {
    ended = true;
  });
  request.resume();
  setTimeout(() => {
    const writer = spawn("/bin/sh", ["-c", `printf hi > '${fifo}'`], { stdio: "ignore" });
    writer.on("error", () => {});
  }, 100);
  setTimeout(() => {
    console.log("fds=" + held.length, "body=" + JSON.stringify(body), "ended=" + ended);
    client.destroy();
    server.close(() => {});
    process.exit(0);
  }, 1200);
});
