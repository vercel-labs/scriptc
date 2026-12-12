import * as dgram from "node:dgram";
const log: string[] = [];
const recv = dgram.createSocket("udp4");
recv.bind(0, "127.0.0.1", () => {
  const port = recv.address().port;
  const s = dgram.createSocket("udp4");
  s.bind(0, "127.0.0.1", () => {
    s.send("bye", port, "127.0.0.1", () => log.push("callback"));
    s.close();
    queueMicrotask(() => log.push("micro"));
    setTimeout(() => {
      log.push("settled");
      console.log(log.join(" "));
      recv.close();
    }, 40);
  });
});
