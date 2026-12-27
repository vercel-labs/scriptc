// Worker options.argv entries convert with String(), not the object
// renderer: an entry's Symbol.toPrimitive member runs with the "string" hint
// and its answer becomes the process.argv text, a symbol renders, and an
// object without its own conversion answers "[object Object]".
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  let hint = "";
  const hooked: any = {
    [Symbol.toPrimitive](received: string) {
      hint = received;
      return "hook";
    },
  };
  const plain: any = { plain: true };
  const worker = new Worker(new URL(import.meta.url), {
    workerData: 1,
    argv: [hooked, plain, 7, null, Symbol("tag")] as any,
  });
  worker.on("message", (message: unknown) => {
    console.log(JSON.stringify(message));
    console.log("hint", JSON.stringify(hint));
  });
} else {
  parentPort!.postMessage(process.argv.slice(2));
}
