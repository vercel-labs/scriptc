// A blockList getter that throws stops net.connect before a socket dials:
// Node propagates the error and the server never sees a connection.
import net from "node:net";

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.destroy();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
let connections = 0;
server.on("connection", () => {
  connections++;
});
const opts = {
  get blockList() {
    throw new Error("boom");
  },
  port,
  host: "127.0.0.1",
};
try {
  net.connect(opts);
} catch (e) {
  console.log("threw", e.message);
}
await new Promise((r) => setTimeout(r, 200));
console.log("connections", connections);
server.close();
