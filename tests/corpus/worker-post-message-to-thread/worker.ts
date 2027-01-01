import { parentPort, postMessageToThread, threadId } from "node:worker_threads";

let last = "none";
const seen: string[] = [];

function describe(value: any, source: number): string {
  const from = source === 0 ? "main" : `thread-${source}`;
  const object = value !== null && typeof value === "object" ? (value as any) : null;
  if (object !== null && object.buffer !== undefined)
    return `buffer ${object.buffer.byteLength} from ${from}`;
  return `${JSON.stringify(value)} from ${from}`;
}

function listener(this: void, value: any, source: number): void {
  last = describe(value, source);
  seen.push(last);
  const object = value !== null && typeof value === "object" ? (value as any) : null;
  if (object !== null && object.slow !== undefined) {
    const until = Date.now() + 60;
    while (Date.now() < until) {}
  }
  if (object !== null && object.boom !== undefined) throw new Error("listener threw");
}

process.on("workerMessage", listener);

parentPort!.on("message", async (command: unknown) => {
  switch (command) {
    case "last":
      parentPort!.postMessage(last);
      return;
    case "seen":
      parentPort!.postMessage(seen.join(" | "));
      return;
    case "post-to-main":
      try {
        await postMessageToThread(0, { from: threadId });
        parentPort!.postMessage("posted to main");
      } catch (error: any) {
        parentPort!.postMessage(`post to main failed ${error.code}`);
      }
      return;
    case "post-to-sibling": {
      const sibling = threadId === 1 ? 2 : 1;
      try {
        await postMessageToThread(sibling, { from: threadId, to: sibling });
        parentPort!.postMessage(`posted to ${sibling}`);
      } catch (error: any) {
        parentPort!.postMessage(`post to ${sibling} failed ${error.code}`);
      }
      return;
    }
    case "drop-listener":
      process.off("workerMessage", listener);
      parentPort!.postMessage("dropped");
      return;
    default:
      parentPort!.postMessage(`unknown ${String(command)}`);
  }
});

setInterval(() => {}, 1000);
