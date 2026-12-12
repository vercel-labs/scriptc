// A bind that waits for the program's resolver counts as pending-bind, so the
// callback it registered runs at its 'listening' slot and a send issued
// meanwhile joins the same queue instead of binding the wildcard itself:
// resolver answer, bind callback, then the send's own lookup.
import * as dgram from "node:dgram";

const log: string[] = [];
const receiver = dgram.createSocket("udp4");
receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
receiver.bind(0, "127.0.0.1", () => {
  const port = receiver.address().port;
  const sender = dgram.createSocket({
    type: "udp4",
    lookup: (address: string, family: number, cb: (err: Error | null, ip: string) => void) => {
      log.push("lookup " + address);
      setTimeout(() => cb(null, "127.0.0.1"), 5);
    },
  });
  sender.bind(0, "bind.test", () => log.push("bind callback"));
  sender.send("hi", port, "target.test", (_err: Error | null, bytes?: number) =>
    log.push("callback " + bytes),
  );
  setTimeout(() => {
    console.log(log.join(" "));
    sender.close();
    receiver.close();
  }, 80);
});
