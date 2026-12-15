// Each server.off("timeout", cb) must release the callback it removed. A
// callback that captures a fresh buffer makes a leaked reference show up as
// live-bytes growth over many add/remove cycles.
import * as http2 from "node:http2";
const server = http2.createServer();
let sink = 0;
const before = process.memoryUsage().heapUsed;
const rounds = 600;
for (let i = 0; i < rounds; i++) {
  const payload = new Uint8Array(150000);
  payload[0] = i % 250;
  const cb = (): void => {
    sink += payload[0]!;
  };
  server.on("timeout", cb);
  server.off("timeout", cb);
}
const after = process.memoryUsage().heapUsed;
console.log("sink=" + sink);
console.log("grew=" + (after - before > 20 * 1024 * 1024));
server.close();
