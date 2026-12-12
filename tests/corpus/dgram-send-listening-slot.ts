// The queue behind an implicit bind drains at its own 'listening' slot, as
// Node registers it when the first send queues: the send's target lookup runs
// before a 'listening' listener added after the send, and a queued close
// follows both.
import * as dgram from "node:dgram";

const log: string[] = [];
const sender = dgram.createSocket({
  type: "udp4",
  lookup: (address: string, family: number, cb: (err: Error | null, ip: string) => void) => {
    log.push("lookup " + address);
    setTimeout(() => cb(null, "127.0.0.1"), 5);
  },
});
sender.send("x", 9, "target.test", () => log.push("callback"));
sender.on("listening", () => log.push("late listening"));
sender.close();
sender.on("close", () => {
  log.push("closed");
  setTimeout(() => console.log(log.join(" ")), 20);
});
