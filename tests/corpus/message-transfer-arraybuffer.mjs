import {
  BroadcastChannel,
  MessageChannel,
  Worker,
  isMainThread,
  markAsUntransferable,
  parentPort,
  receiveMessageOnPort,
} from "node:worker_threads";

// A listed ArrayBuffer is transferred like Node's: the sender's buffer and its
// views detach (byteLength 0) and the bytes arrive in the message; the list may
// name a buffer the message itself does not carry. BroadcastChannel ignores a
// second argument, as Node does.
const show = (result) => (result === undefined ? "none" : "message=" + JSON.stringify(result.message));

if (isMainThread) {
  {
    const { port1, port2 } = new MessageChannel();
    const buffer = new ArrayBuffer(4);
    new Uint8Array(buffer).set([1, 2, 3, 4]);
    const view = new Uint8Array(buffer);
    port2.postMessage({ buffer, view }, [buffer]);
    const got = receiveMessageOnPort(port1).message;
    console.log("port sender", buffer.byteLength, view.byteLength, view.length);
    console.log("port got", got.buffer instanceof ArrayBuffer, got.buffer.byteLength, [...new Uint8Array(got.buffer)].join(""), got.view.length, [...got.view].join(""));
    port1.close();
    port2.close();
  }
  {
    const { port1, port2 } = new MessageChannel();
    const spare = new ArrayBuffer(2);
    port2.postMessage("plain", [spare]);
    console.log("spare sender", spare.byteLength, show(receiveMessageOnPort(port1)));
    port1.close();
    port2.close();
  }
  {
    const { port1, port2 } = new MessageChannel();
    const shared = new SharedArrayBuffer(4);
    const marked = new ArrayBuffer(4);
    markAsUntransferable(marked);
    /* A buffer this program already transferred is detached on the sender. */
    const detached = new ArrayBuffer(4);
    port2.postMessage("detach", [detached]);
    for (const [label, item] of [["shared", shared], ["object", {}], ["marked", marked], ["detached", detached]]) {
      try {
        port2.postMessage("x", [item]);
        console.log(label, "ok");
      } catch (error) {
        console.log(label, error.name, error.code, JSON.stringify(error.message));
      }
    }
    port1.close();
    port2.close();
  }
  {
    const worker = new Worker(new URL(import.meta.url));
    const buffer = new ArrayBuffer(3);
    new Uint8Array(buffer).set([7, 8, 9]);
    worker.postMessage({ buffer }, [buffer]);
    console.log("worker sender", buffer.byteLength);
    worker.once("message", (got) => {
      console.log("worker got", got.buffer instanceof ArrayBuffer, [...new Uint8Array(got.buffer)].join(""));
      worker.terminate();
      const a = new BroadcastChannel("transfer-bc");
      const b = new BroadcastChannel("transfer-bc");
      const channel = new ArrayBuffer(2);
      new Uint8Array(channel)[0] = 9;
      a.postMessage(channel, [channel]);
      console.log("bc sender", channel.byteLength);
      b.onmessage = (event) => {
        console.log("bc got", event.data instanceof ArrayBuffer, event.data.byteLength, new Uint8Array(event.data)[0]);
        a.close();
        b.close();
      };
    });
  }
} else {
  parentPort.once("message", (got) => parentPort.postMessage(got));
}
