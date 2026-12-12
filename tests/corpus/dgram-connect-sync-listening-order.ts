// connectSync on an unbound socket binds the wildcard first, so 'listening'
// reaches its listeners on a tick that lands before the 'connect' it owes.
import * as dgram from "node:dgram";

const log: string[] = [];
const receiver = dgram.createSocket("udp4");
receiver.bind(0, "127.0.0.1", () => {
  const sender = dgram.createSocket("udp4");
  sender.on("listening", () => log.push("listening"));
  sender.on("connect", () => log.push("connect"));
  sender.connectSync(receiver.address().port, "127.0.0.1");
  setTimeout(() => {
    console.log(log.join(" "));
    sender.close();
    receiver.close();
  }, 40);
});
