import { BroadcastChannel, MessageChannel, receiveMessageOnPort } from "node:worker_threads";

// receiveMessageOnPort drains an open BroadcastChannel's queue like a port's,
// and a closed channel is no port at all: it fails the same check as any
// other value. A channel never receives its own posts.
const show = (result) =>
  result === undefined
    ? "none"
    : "message=" + JSON.stringify(result.message) + " own=" + Object.prototype.hasOwnProperty.call(result, "message");

{
  const a = new BroadcastChannel("drain-1");
  const b = new BroadcastChannel("drain-1");
  a.postMessage("m1");
  a.postMessage({ m: 2 });
  console.log("drain", show(receiveMessageOnPort(b)), show(receiveMessageOnPort(b)), show(receiveMessageOnPort(b)));
  b.onmessage = (event) => console.log("delivered", JSON.stringify(event.data));
  setTimeout(() => {
    a.close();
    b.close();
  }, 10);
}

{
  const a = new BroadcastChannel("self-1");
  a.postMessage("self");
  console.log("self", show(receiveMessageOnPort(a)));
  a.close();
}

{
  const a = new BroadcastChannel("closed-1");
  const b = new BroadcastChannel("closed-1");
  a.postMessage("kept");
  b.close();
  try {
    receiveMessageOnPort(b);
    console.log("closed", "no throw");
  } catch (error) {
    console.log("closed", error.name, error.code, JSON.stringify(error.message));
  }
  a.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage("p1");
  console.log("port", show(receiveMessageOnPort(port1)));
  port1.close();
  port2.close();
  try {
    receiveMessageOnPort({});
    console.log("object", "no throw");
  } catch (error) {
    console.log("object", error.name, error.code);
  }
}
