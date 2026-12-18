// The store of a request-scoped AsyncLocalStorage holds a Set of the child
// processes it spawned. After each child exits and its terminal events have
// run, the child, the channel and the store must be collectable even while
// the Set still holds the child: no settled handle may keep the snapshot it
// captured when it was spawned.
import { fork } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";

interface Store {
  children: Set<import("node:child_process").ChildProcess>;
}

const als = new AsyncLocalStorage<Store>();
const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const worker = fileURLToPath(new URL(`./worker.${extension}`, import.meta.url));
const TOTAL = 100;
let started = 0;
let done = 0;

const start = (): void => {
  if (started >= TOTAL) return;
  started++;
  const store: Store = { children: new Set() };
  als.run(store, () => {
    const child = fork(worker, [], { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [] });
    store.children.add(child);
    child.on("exit", () => {
      done++;
      if (done === TOTAL) console.log("children", done);
      else start();
    });
  });
};
for (let i = 0; i < 8; i++) start();
