// postMessage with a transfer list can detach the sender's ArrayBuffer. The
// program-wide mutable-buffers fact must see that call before any body
// lowers: a typed-array callback lowered earlier (here reduceRight, whose
// sender function is declared later) must read the live view and pass
// undefined once the buffer is gone, as Node does.
import { MessageChannel } from "node:worker_threads";

const { port1, port2 } = new MessageChannel();
const arr = new Uint8Array([10, 20, 30]);
const seen: string[] = [];
function sender(): void {
  port1.postMessage("got", [arr.buffer]);
}
arr.reduceRight((acc: number, value, i) => {
  if (i === 2) sender();
  seen.push(String(value));
  return acc;
}, 0);
console.log(seen.join(","), arr.length, arr.byteLength);
port1.close();
port2.close();
