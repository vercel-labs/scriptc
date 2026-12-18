// A FIFO writer that connects, stays a moment, and disconnects without
// writing: the response must end with an empty body, even though no read
// ever observes the writer (the wait watches for it off the loop).
import * as http2 from "node:http2";
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const dir = fs.mkdtempSync(join(tmpdir(), "h2-fifo-bp-"));
const fifo = join(dir, "pipe");

await new Promise<void>((resolve) => {
  spawn("mkfifo", [fifo], { stdio: "ignore" }).on("exit", () => resolve());
});

await new Promise<void>((resolve) => {
  const server = http2.createServer();
  server.on("stream", (stream) => {
    stream.on("error", () => {});
    stream.respondWithFile(fifo, { ":status": 200 });
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const request = client.request({ ":path": "/" });
    let body = "";
    request.on("error", () => {});
    request.on("response", (headers) => lines.push(`response ${String(headers[":status"])}`));
    request.on("data", (chunk: Buffer) => {
      body += String(chunk);
    });
    request.on("end", () => lines.push(`body ${JSON.stringify(body)}`));
    request.resume();
    setTimeout(() => {
      // open, hold past a poll interval, close without writing
      spawn("/bin/sh", ["-c", `exec 3>'${fifo}'; sleep 0.3; exec 3>&-`], { stdio: "ignore" }).on(
        "error",
        () => {},
      );
    }, 50);
    setTimeout(() => {
      client.destroy();
      server.close(() => resolve());
    }, 1300);
  });
});

for (const line of lines.sort()) console.log(line);
