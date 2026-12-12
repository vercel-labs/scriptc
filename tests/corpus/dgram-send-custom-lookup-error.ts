// A program's own lookup answers a send with its Error: Node hands that same
// object to the completion callback, code included, and does so even when the
// socket was closed while the lookup was in flight.
import * as dgram from "node:dgram";

const log: string[] = [];
const boom = new Error("custom lookup exploded") as NodeJS.ErrnoException;
boom.code = "EBOOM";
type LookupCallback = (error: Error | null, ip: string) => void;
const lookup = (host: string, family: number, callback: LookupCallback) => {
  log.push("lookup " + host);
  if (host === "127.0.0.1") callback(null, host);
  else setTimeout(() => callback(boom, ""), 5);
};

const receiver = dgram.createSocket("udp4");
receiver.bind(0, "127.0.0.1", () => {
  const port = receiver.address().port;
  const sender = dgram.createSocket({ type: "udp4", lookup });
  sender.bind(0, "127.0.0.1", () => {
    sender.send("x", port, "boom.example", (err: NodeJS.ErrnoException | null) => {
      log.push("callback " + (err === boom ? "same" : "different") + " " + (err && err.code));
    });
    sender.close();
    queueMicrotask(() => log.push("micro"));
    setTimeout(() => {
      console.log(log.join(" "));
      receiver.close();
    }, 60);
  });
});
