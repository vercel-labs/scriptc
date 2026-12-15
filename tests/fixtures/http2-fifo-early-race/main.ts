// A FIFO writer already waiting in open() connects the instant
// respondWithFile opens the read side, writes nothing, and closes. The
// response has ended (the FIFO reached EOF); losing the early-writer fact
// makes the runtime wait for a writer that will never come. Repeated so a
// scheduling race in the response setup shows up as a round that never ends.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http2 from "node:http2";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h2-fifo-race-"));
const fifo = path.join(dir, "pipe");
execFileSync("mkfifo", [fifo]);

const rounds = 40;
let ended = 0;
for (let i = 0; i < rounds; i++) {
  const done = await new Promise<boolean>((resolve) => {
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.respondWithFile(fifo, { ":status": 200 });
    });
    server.listen(0, "127.0.0.1", () => {
      // The writer is waiting in open() before the request arrives.
      const writer = spawn("/bin/sh", ["-c", `exec 3>'${fifo}'; exec 3>&-`], {
        stdio: "ignore",
      });
      writer.on("error", () => {});
      const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      client.on("error", () => {});
      const request = client.request({ ":path": "/fifo" });
      request.on("error", () => {});
      let finished = false;
      request.on("end", () => {
        finished = true;
      });
      request.resume();
      setTimeout(() => {
        client.destroy();
        server.close(() => resolve(finished));
      }, 250);
    });
  });
  if (done) ended++;
}
console.log(`ended=${ended}/${rounds}`);
