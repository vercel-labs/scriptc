// The blockList getter runs before the other option values are borrowed: a
// getter that replaces options.host must not leave the dialer using the old
// value, which the replacement released.
import net from "node:net";

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.end("x");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const opts = {
  get blockList() {
    opts.host = ["127", "0", "0", "1"].join(".");
    return undefined;
  },
  port,
  host: ["192", "0", "2", "1"].join("."),
};
const connected = await new Promise((resolve) => {
  const s = net.connect(opts);
  const timer = setTimeout(() => {
    s.destroy();
    resolve("timeout");
  }, 1000);
  s.on("connect", () => {
    clearTimeout(timer);
    s.destroy();
    resolve("connected");
  });
  s.on("error", (e) => {
    clearTimeout(timer);
    resolve(e.code);
  });
});
console.log("dial", connected);
server.close();
