import { Worker, isMainThread } from "node:worker_threads";

// WebAssembly.Suspending built from the constructor value carries no reader of
// its own, so the promise an import returns adopts a class instance's
// inherited `then` through the reader the program registered at startup. That
// reader lives in the running thread's slot: a Worker registers its own at
// startup, and a wrapper built there adopts the class exactly as the main
// thread's does instead of fulfilling with the instance itself.
//
// The module text is tests/wasm-spec/corpus/jspi-basic.wat: `run` adds one to
// what the suspending `js.fetch` import answers.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAX8Bf2AAAX8CLgQCanMFZmV0Y2gAAAJqcwVwbGFpbgAAAmpzBXZhbHVlAAECanMGcmVqZWN0AAEDBgUAAAABAQcuBQNydW4ABAVpbm5lcgAFBXZpYUpzAAYIdmlhVmFsdWUABwl2aWFSZWplY3QACAojBQkAIAAQAEEBagsGACAAEAALBgAgABABCwQAEAILBAAQAws=",
  "base64",
);

class Adopting {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  then(resolve: (value: number) => void): void {
    resolve(this.value);
  }
}

async function runInThread(label: string): Promise<void> {
  const Suspending = WebAssembly.Suspending;
  const imports = {
    js: {
      fetch: new Suspending((): Adopting => new Adopting(21)),
      plain: (value: number): number => value,
      value: (): number => 1,
      reject: (): number => 1,
    },
  } as unknown as WebAssembly.Imports;
  const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), imports);
  type WasmCall = (value: number) => number;
  const run = WebAssembly.promising(instance.exports.run as WasmCall) as (
    value: number,
  ) => Promise<number>;
  console.log(label, await run(20));
}

if (isMainThread) {
  await runInThread("main");
  const worker = new Worker(new URL(import.meta.url));
  await new Promise<void>((resolve, reject) => {
    worker.on("message", (line: string) => console.log(line));
    worker.on("error", reject);
    worker.on("exit", () => resolve());
  });
} else {
  await runInThread("worker");
}
