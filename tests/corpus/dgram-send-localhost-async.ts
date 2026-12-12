import * as dgram from "node:dgram";
const log: string[] = [];
const recv = dgram.createSocket("udp4");
recv.bind(0, "127.0.0.1", () => {
  const port = recv.address().port;
  const s = dgram.createSocket("udp4");
  s.bind(0, "127.0.0.1", () => {
    s.send("hey", port, "localhost", (err: Error | null, bytes?: number) => log.push("callback " + (err === null ? "null" : "error") + " " + bytes));
    queueMicrotask(() => log.push("micro"));
    setTimeout(() => {
      console.log(log.join(" "));
      s.close();
      recv.close();
    }, 60);
  });
});
