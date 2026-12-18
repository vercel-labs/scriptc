import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";

// receiveMessageOnPort on a closed port: Node drains what was queued before
// the close, and a message the other side posts afterwards still queues on the
// closed end; the peer's queue keeps what the closing side sent. A detached
// port has no queue here, but a closed one does.
const show = (result) =>
  result === undefined
    ? "none"
    : "message=" + JSON.stringify(result.message) + " own=" + Object.prototype.hasOwnProperty.call(result, "message");

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage(1);
  port2.postMessage(2);
  port1.close();
  console.log("drain", show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port1.close();
  port2.postMessage(3);
  console.log("after close", show(receiveMessageOnPort(port1)));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage(undefined);
  port1.close();
  const result = receiveMessageOnPort(port1);
  console.log("undefined message", show(result), "typeof=" + typeof result.message);
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage("x");
  port1.close();
  port1.close();
  console.log("double close", show(receiveMessageOnPort(port1)));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port1.postMessage("from1");
  port1.close();
  console.log("peer", show(receiveMessageOnPort(port2)), show(receiveMessageOnPort(port2)));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  port2.postMessage("from2");
  port2.close();
  console.log("closed by peer", show(receiveMessageOnPort(port1)), show(receiveMessageOnPort(port1)));
  port1.close();
}
