import { Worker } from "node:worker_threads";

// A Worker entry returned by a TypeScript-private, zero-parameter method:
// every reference to the method is a direct call through `this`, so the
// bounder follows its returns to the module-relative URL.
class Pool {
  private getWorkerPath(): URL {
    return new URL("./worker.ts", import.meta.url);
  }

  start(): Worker {
    return new Worker(this.getWorkerPath());
  }
}

console.log(typeof new Pool().start);
