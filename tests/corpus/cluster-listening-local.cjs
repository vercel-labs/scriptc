const cluster = require("node:cluster");
const net = require("node:net");
const dgram = require("node:dgram");

if (cluster.isPrimary) {
  let notified = 0;
  const worker = cluster.fork();
  cluster.on("listening", () => notified++);
  worker.on("message", (report) => console.log("report", report.step, report.port > 0));
  worker.on("exit", () => console.log("primary", notified));
} else {
  const bound = new net.BoundSocket({ port: 0, host: "127.0.0.1" });
  const adopted = net.createServer((socket) => socket.end());
  adopted.listen(bound, () => {
    cluster.worker.send({ step: "adopted", port: adopted.address().port });
    adopted.close(() => {
      const sync = dgram.createSocket("udp4");
      sync.bindSync({ port: 0, address: "127.0.0.1" });
      sync.on("listening", () => {
        cluster.worker.send({ step: "sync", port: sync.address().port });
        sync.close(() => process.exit(0));
      });
    });
  });
}
