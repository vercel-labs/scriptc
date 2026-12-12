// A connect the socket's sendBlockList refuses removes the completion it
// registered, not whichever 'connect' listener came last: the completion runs
// and a listener registered after the connect does not.
import * as dgram from "node:dgram";
import * as net from "node:net";

const log: string[] = [];
const blocked = new net.BlockList();
blocked.addAddress("127.0.0.1", "ipv4");

const receiver = dgram.createSocket("udp4");
receiver.bind(0, "127.0.0.1", () => {
  const port = receiver.address().port;
  const sender = dgram.createSocket({ type: "udp4", sendBlockList: blocked });
  sender.connect(port, "127.0.0.1", () => log.push("completion"));
  sender.on("connect", () => log.push("later listener"));
  setTimeout(() => {
    console.log(log.join(" "));
    sender.close();
    receiver.close();
  }, 40);
});
