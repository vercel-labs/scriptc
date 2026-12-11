// Listing the same ArrayBuffer twice is a DataCloneError: Node rejects the
// transfer list before it sends anything or detaches the sender's buffer.
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";
const { port1, port2 } = new MessageChannel();
const buffer = new ArrayBuffer(4);
new Uint8Array(buffer).set([1, 2, 3, 4]);
try {
  port2.postMessage({ buffer }, [buffer, buffer]);
  console.log("sent", buffer.byteLength, receiveMessageOnPort(port1) === undefined ? "none" : "message");
} catch (error) {
  console.log("threw", error.name, JSON.stringify(error.message), "attached", buffer.byteLength);
}
port1.close();
port2.close();
