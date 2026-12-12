// A send from a timer callback on a socket that has not bound yet waits for
// the implicit bind: the socket's 'listening' is emitted inside the bind's
// lookup answer, before the next tick the timer turn queues after the send,
// and the completion callback follows that tick on a tick of its own.
import * as dgram from "node:dgram";

const log: string[] = [];

const receiver = dgram.createSocket("udp4");
receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
receiver.bind(0, "127.0.0.1", () => {
  const port = receiver.address().port;
  setTimeout(() => {
    const sender = dgram.createSocket("udp4");
    sender.on("listening", () => log.push("listening"));
    sender.send("timer", port, "127.0.0.1", (err: Error | null, bytes?: number) => {
      log.push("callback " + (err === null ? "null" : "error") + " " + bytes);
    });
    log.push("sent");
    process.nextTick(() => log.push("tick"));
    queueMicrotask(() => log.push("micro"));
    setTimeout(() => {
      console.log(log.join(" "));
      sender.close();
      receiver.close();
    }, 60);
  }, 10);
});
