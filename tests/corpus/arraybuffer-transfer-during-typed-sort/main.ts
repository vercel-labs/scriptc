// A comparator may transfer the receiver's buffer: the sort then stops
// writing (the view reports no elements), instead of writing into storage
// the transfer already freed.
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";
const { port1, port2 } = new MessageChannel();
const buffer = new ArrayBuffer(8);
const values = new Int32Array(buffer);
values[0] = 2;
values[1] = 1;
values.sort((a, b) => {
  try {
    port2.postMessage("x", [buffer]);
  } catch {}
  return a - b;
});
console.log("sorted", values.length, values.byteLength, buffer.byteLength);
receiveMessageOnPort(port1);
port1.close();
port2.close();
