// A bind whose resolver answer cannot be bound reports 'error' and drops the
// work queued behind it: the send made during the bind never calls back and
// the bind callback never runs, and nothing of either is left behind.
import * as dgram from "node:dgram";

const log: string[] = [];
const sock = dgram.createSocket({
  type: "udp4",
  lookup: (address: string, family: number, cb: (err: Error | null, ip: string) => void) => {
    log.push("lookup " + address);
    setTimeout(() => cb(null, address === "bind.test" ? "192.0.2.123" : "127.0.0.1"), 5);
  },
});
sock.on("error", (err: NodeJS.ErrnoException) => log.push("error " + err.code));
sock.bind(0, "bind.test", () => log.push("bind callback"));
sock.send("x", 9, "target.test", () => log.push("send callback"));
setTimeout(() => console.log(log.join(" ")), 60);
