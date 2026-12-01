import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";

// A receiver that has finished closing keeps what arrived before the close and
// drops what the sender posts afterwards, so its queue cannot grow past it.
const show = (result) =>
  result === undefined
    ? "none"
    : "message=" + JSON.stringify(result.message) + " own=" + Object.prototype.hasOwnProperty.call(result, "message");

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage("before");
  port1.close();
  port2.postMessage("between");
  console.log("kept", show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  let closed = false;
  port2.once("close", () => {
    closed = true;
  });
  port1.close();
  setTimeout(() => {
    console.log("peer closed", closed);
    const payload = "x".repeat(8192);
    const before = process.memoryUsage().rss;
    for (let i = 0; i < 100000; i++) port2.postMessage({ i, payload });
    const growth = process.memoryUsage().rss - before;
    console.log("dropped", show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)));
    console.log("bounded", growth < 512 * 1024 * 1024, "growth under 512 MiB:", growth < 512 * 1024 * 1024);
  }, 10);
}
