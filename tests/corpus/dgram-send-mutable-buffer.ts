// A send keeps the Buffer it was given, as Node's send keeps its list: a
// write to the buffer before the address stage answers is what goes on the
// wire.
import * as dgram from "node:dgram";

const log: string[] = [];
const receiver = dgram.createSocket("udp4");
receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
receiver.bind(0, "127.0.0.1", () => {
  const port = receiver.address().port;
  const sender = dgram.createSocket("udp4");
  sender.bind(0, "127.0.0.1", () => {
    const payload = Buffer.from("abc");
    sender.send(payload, port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
      log.push("callback " + bytes),
    );
    payload[0] = 0x7a;
    setTimeout(() => {
      console.log(log.join(" "));
      sender.close();
      receiver.close();
    }, 40);
  });
});
