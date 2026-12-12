import * as dgram from "node:dgram";
const log: string[] = [];
const recv = dgram.createSocket("udp4");
recv.on("message", (m: Buffer) => log.push("message " + m.toString()));
recv.bind(0, "127.0.0.1", () => {
  const port = recv.address().port;
  const s = dgram.createSocket("udp4");
  s.on("listening", () => log.push("listening"));
  s.send("hi", port, "127.0.0.1", (err: Error | null, bytes?: number) => log.push("callback " + (err === null ? "null" : "error") + " " + bytes));
  log.push("sent");
  process.nextTick(() => {
    log.push("first");
    process.nextTick(() => log.push("nested"));
  });
  process.nextTick(() => log.push("last"));
  queueMicrotask(() => log.push("micro"));
  setTimeout(() => {
    console.log(log.join(" "));
    s.close();
    recv.close();
  }, 40);
});
