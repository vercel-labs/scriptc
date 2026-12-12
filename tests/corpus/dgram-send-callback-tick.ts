// send's completion callback runs on the next tick, where Node runs it: after
// the calling turn's synchronous code and its process.nextTick callbacks, and
// before the promise jobs that turn queued. A connected send has no address
// step, so its callback is a plain nextTick and lands before the nextTick the
// turn queues after it; an unbound socket's send binds first, so the socket's
// 'listening' is emitted before the callback.
import * as dgram from "node:dgram";

const log: string[] = [];

const bound = (): Promise<void> =>
  new Promise<void>((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const socket = dgram.createSocket("udp4");
      socket.bind(0, "127.0.0.1", () => {
        log.push("send");
        socket.send("first", port, "127.0.0.1", (err, bytes) => {
          log.push("callback " + (err === null ? "null" : "error") + " " + String(bytes));
        });
        log.push("after send");
        process.nextTick(() => log.push("nextTick"));
        queueMicrotask(() => log.push("microtask"));
        Promise.resolve().then(() => log.push("promise"));
        setImmediate(() => {
          log.push("immediate");
          socket.connect(port, "127.0.0.1", () => {
            log.push("connected");
            socket.send("second", (err, bytes) => {
              log.push("connected callback " + (err === null ? "null" : "error") + " " + String(bytes));
            });
            process.nextTick(() => log.push("connected nextTick"));
            log.push("after connected send");
            setTimeout(() => {
              socket.close();
              receiver.close();
              resolve();
            }, 60);
          });
        });
      });
    });
  });

const unbound = (): Promise<void> =>
  new Promise<void>((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.bind(0, "127.0.0.1", () => {
      const sender = dgram.createSocket("udp4");
      sender.on("listening", () => log.push("implicit listening"));
      sender.send("third", receiver.address().port, "127.0.0.1", (err, bytes) => {
        log.push("implicit callback " + (err === null ? "null" : "error") + " " + String(bytes));
      });
      log.push("implicit sent");
      setTimeout(() => {
        sender.close();
        receiver.close();
        resolve();
      }, 60);
    });
  });

await bound();
await unbound();
console.log(log.join("\n"));
