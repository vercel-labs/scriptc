// WebAssembly.Memory's buffer borrows the engine's mapped memory: it cannot
// be transferred, and Node refuses it as an untransferable value.
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";
const memory = new WebAssembly.Memory({ initial: 1 });
const buffer = memory.buffer;
const { port1, port2 } = new MessageChannel();
try {
  port2.postMessage(buffer, [buffer]);
  console.log("posted", buffer.byteLength);
} catch (error: any) {
  console.log(error.name, error.message);
}
console.log("still", buffer.byteLength, new Uint8Array(buffer, 0, 1)[0]);
receiveMessageOnPort(port1);
port1.close();
port2.close();
process.exit(0);
