// A FIFO response's wait must not leak its watch descriptor: many completed
// responses leave the open-fd count where it started.
import * as http2 from "node:http2";
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(join(tmpdir(), "h2-fifo-fds-"));
const fifo = join(dir, "pipe");

await new Promise<void>((resolve) => {
  spawn("mkfifo", [fifo], { stdio: "ignore" }).on("exit", () => resolve());
});

const openFds = (): number => {
  try {
    return fs.readdirSync("/proc/self/fd").length;
  } catch {
    return -1; /* not Linux: nothing to count */
  }
};

const rounds = 1000;
const before = openFds();
for (let i = 0; i < rounds; i++) {
  await new Promise<void>((resolve) => {
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.respondWithFile(fifo, { ":status": 200 });
    });
    server.listen(0, "127.0.0.1", () => {
      const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const request = client.request({ ":path": "/" });
      request.on("error", () => {});
      request.on("end", () => {
        client.destroy();
        server.close(() => resolve());
      });
      request.resume();
      setTimeout(() => {
        // a writer that connects and closes without writing
        spawn("/bin/sh", ["-c", `exec 3>'${fifo}'; exec 3>&-`], { stdio: "ignore" }).on(
          "exit",
          () => {},
        );
      }, 5);
    });
  });
}
const growth = openFds() - before;
// Linux only: a fixed few fds is the runtime's own; anything that grew with
// the rounds would be the leak this row exists for.
console.log(`rounds ${rounds} fd growth ${growth <= 8 ? "flat" : String(growth)}`);
