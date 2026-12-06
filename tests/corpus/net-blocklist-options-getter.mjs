// net.connect reads options.blockList with Get: a getter-provided BlockList
// is honoured, and a blocked address fails the dial before it is attempted.
import net from "node:net";

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.end("x");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const opts = {
  get blockList() {
    const list = new net.BlockList();
    list.addAddress("127.0.0.1", "ipv4");
    console.log("getter ran");
    return list;
  },
  port,
  host: "127.0.0.1",
};
await new Promise((resolve) => {
  const s = net.connect(opts);
  const timer = setTimeout(() => {
    console.log("timeout");
    s.destroy();
    resolve();
  }, 500);
  s.on("connect", () => {
    clearTimeout(timer);
    console.log("connected");
    s.destroy();
    resolve();
  });
  s.on("error", (e) => {
    clearTimeout(timer);
    console.log("error", e.code, e.message);
    resolve();
  });
});
server.close();
