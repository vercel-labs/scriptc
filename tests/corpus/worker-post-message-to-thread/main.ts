import { Worker, postMessageToThread, threadId } from "node:worker_threads";

function report(label: string, run: () => Promise<unknown>): Promise<void> {
  return run().then(
    (value) => console.log(label, "resolved", value),
    (error: any) => console.log(label, "rejected", error.code, error.message),
  );
}

const first = new Worker(new URL("./worker.ts", import.meta.url));
const second = new Worker(new URL("./worker.ts", import.meta.url));

function ask(worker: Worker, command: unknown): Promise<any> {
  return new Promise((resolve) => {
    worker.once("message", resolve);
    worker.postMessage(command);
  });
}

async function delivered(label: string, worker: Worker): Promise<void> {
  console.log(label, "worker saw", await ask(worker, "seen"));
}

async function main(): Promise<void> {
  console.log("thread ids", first.threadId, second.threadId);

  process.on("workerMessage", (value: any, source: number) => {
    const from = source === first.threadId || source === second.threadId ? "worker" : source;
    console.log("main heard", JSON.stringify(value), "from", from, typeof source);
  });

  await report("to worker", () => postMessageToThread(first.threadId, { hello: 1 }));
  await delivered("to worker", first);

  await report("throwing listener", () => postMessageToThread(first.threadId, { boom: 1 }));
  await delivered("throwing listener", first);

  await report("same thread", () => postMessageToThread(threadId, 1));
  await report("unknown id", () => postMessageToThread(999, { nope: 1 }));
  await report("unknown id bad list", () => postMessageToThread(999, {}, "x" as any));
  await report("unknown id zero timeout", () => postMessageToThread(999, 1, [], 0));
  await report("unknown id zero timeout third", () => postMessageToThread(999, 1, 0));
  await report("unknown id infinite timeout", () => postMessageToThread(999, 1, [], Infinity));
  await report("string transfer list", () => postMessageToThread(first.threadId, {}, "x" as any));
  await report("negative timeout", () => postMessageToThread(first.threadId, 1, [], -1));
  await report("nan timeout", () => postMessageToThread(first.threadId, 1, [], Number.NaN));
  await report("string timeout", () => postMessageToThread(first.threadId, 1, [], "x" as any));

  const options = { transfer: {} } as any;
  await report("transfer options object", () => postMessageToThread(first.threadId, 1, options));
  const cyclic: any = {};
  cyclic.transfer = cyclic;
  await report("transfer options cycle", () => postMessageToThread(first.threadId, 1, cyclic));
  const empty = { transfer: [] } as any;
  await report("transfer options empty", () => postMessageToThread(first.threadId, { empty: 1 }, empty));

  await report("zero timeout", () => postMessageToThread(first.threadId, { zero: 1 }, [], 0));
  console.log("zero delivered", await ask(first, "last"));

  await report("slow timeout", () => postMessageToThread(first.threadId, { slow: 1 }, [], 20));
  console.log("slow delivered", await ask(first, "last"));

  await report("infinite timeout", () => postMessageToThread(first.threadId, { inf: 1 }, [], Infinity));
  await report("long timeout", () => postMessageToThread(first.threadId, { big: 1 }, [], 2147483648));

  const buffer = new ArrayBuffer(8);
  new Uint8Array(buffer).set([1, 2, 3, 4, 5, 6, 7, 8]);
  await report("transfer", () => postMessageToThread(first.threadId, { buffer }, [buffer]));
  console.log("sender detached", buffer.byteLength);
  await delivered("transfer", first);

  const queued = [
    postMessageToThread(first.threadId, { at: 1 }),
    postMessageToThread(first.threadId, { at: 2 }),
    postMessageToThread(first.threadId, { at: 3 }),
  ];
  await Promise.all(queued);
  console.log("queued delivered", await ask(first, "last"));

  let promise: Promise<void> | undefined;
  try {
    promise = postMessageToThread(threadId, 1);
  } catch {
    console.log("same thread threw synchronously");
  }
  console.log("returns promise", promise instanceof Promise);
  await promise!.catch((error: any) => console.log("chained rejection", error.code));

  console.log("listener count", process.listenerCount("workerMessage"));
  const once = (value: any) => console.log("once heard", JSON.stringify(value));
  process.once("workerMessage", once);
  console.log("count with once", process.listenerCount("workerMessage"));
  process.off("workerMessage", once);
  console.log("count without once", process.listenerCount("workerMessage"));
  try {
    process.off("workerMessage", JSON.parse("1"));
  } catch (error: any) {
    console.log("off non-function", error.name, error.code, error.message);
  }

  await report("worker to main", () => ask(first, "post-to-main"));
  await report("worker to sibling", () => ask(first, "post-to-sibling"));
  console.log("sibling saw", await ask(second, "seen"));

  await ask(first, "drop-listener");
  await report("no listener", () => postMessageToThread(first.threadId, { after: 1 }));

  await first.terminate();
  await second.terminate();
  await report("after exit", () => postMessageToThread(first.threadId, 1));
}

main();
