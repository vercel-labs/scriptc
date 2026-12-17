import { AsyncLocalStorage } from "node:async_hooks";

declare global {
  var StorageCtor: typeof AsyncLocalStorage;
}

const globals = globalThis;
console.log((globals.StorageCtor ?? void 0) !== void 0);

const storage = new AsyncLocalStorage<number>();
console.log(storage.run(42, () => storage.getStore()));
