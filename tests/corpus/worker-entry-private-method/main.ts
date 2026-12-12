// A computed Worker entry bounded through a TypeScript-private method's
// return (issue #4938): a factory class names its worker file in a private
// method, and the entry is the value that method returns.
import { Worker } from "node:worker_threads";

class Pool {
  private getWorkerPath(): URL {
    return new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);
  }

  #entry(): URL {
    return this.getWorkerPath();
  }

  start(workerData: number): Promise<number> {
    return new Promise<number>((resolve) => {
      const worker = new Worker(this.#entry(), { workerData });
      worker.once("message", (value: number) => resolve(value));
    });
  }
}

console.log("worker", await new Pool().start(21));
