// A FIFO writer that connects as soon as respondWithFile opens the read side:
// one closes without writing (the response ends empty — the FIFO has ended,
// not "no writer yet"), one writes and closes at once (the bytes are the
// body). Node ends both; waiting for another writer would hang the request.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http2 from "node:http2";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

function scenario(label: string, writerScript: string): Promise<void> {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fifo-early-${label}-`));
    const fifo = path.join(dir, "stream.fifo");
    execFileSync("mkfifo", [fifo]);
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.respondWithFile(fifo, { ":status": 200 });
    });
    server.listen(0, "127.0.0.1", () => {
      const child = spawn("sh", ["-c", `exec 3>'${fifo}'; ${writerScript}`], { stdio: "ignore" });
      child.on("error", () => {});
      const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      client.on("error", () => {});
      const req = client.request({ ":path": "/fifo" });
      req.on("error", () => {});
      let body = "";
      let ended = false;
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        ended = true;
      });
      req.resume();
      setTimeout(() => {
        lines.push(`${label} body=${body} ended=${ended}`);
        child.kill();
        client.destroy();
        server.close(() => resolve());
      }, 500);
    });
  });
}

await scenario("empty", "exec 3>&-");
await scenario("fast", "printf fast >&3; exec 3>&-");

for (const line of lines.sort()) console.log(line);
