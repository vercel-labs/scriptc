// Body iteration started AFTER destroy(): Node's reader rejects with
// ERR_STREAM_PREMATURE_CLOSE; a clean end would hide the destroy from the
// program.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const server = http2.createServer((req, res) => {
  req.on("error", () => {});
  void res;
  req.destroy();
  void (async () => {
    try {
      for await (const chunk of req) {
        void chunk;
      }
      lines.push("iteration ended");
    } catch (error) {
      const err = error as Error & { code?: string };
      lines.push(`iteration threw ${String(err.code)} ${err.message}`);
    }
    setTimeout(() => {
      server.close(() => {
        for (const line of lines) console.log(line);
      });
    }, 50);
  })();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
client.on("error", () => {});
const req = client.request({ ":path": "/iter", ":method": "POST" });
req.on("error", () => {});
req.end("body");
setTimeout(() => client.destroy(), 400);
