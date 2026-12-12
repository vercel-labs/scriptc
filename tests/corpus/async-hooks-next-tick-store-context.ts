// node:async_hooks with AsyncLocalStorage: a tick's init, before, callback and
// after run inside the store the tick captured, and its destroy runs outside
// it. A tick scheduled from an 'exit' listener never runs and reports neither
// init nor destroy.
import { AsyncLocalStorage, createHook } from "node:async_hooks";

const store = new AsyncLocalStorage<string>();
const order: string[] = [];
let tickId = -1;
let exiting = false;

const describe = (stage: string): string => `${stage}:${store.getStore() ?? "none"}`;

const hook = createHook({
  init(id, type) {
    if (exiting) {
      if (type === "TickObject") order.push(describe("exit-init"));
      return;
    }
    if (type !== "TickObject" || store.getStore() !== "creation") return;
    tickId = id;
    order.push(describe("init"));
  },
  before(id) {
    if (id === tickId) order.push(describe("before"));
  },
  after(id) {
    if (id === tickId) order.push(describe("after"));
  },
  destroy(id) {
    if (exiting) {
      order.push(describe("exit-destroy"));
      return;
    }
    if (id === tickId) order.push(describe("destroy"));
  },
});
hook.enable();

store.run("creation", () => {
  process.nextTick(() => {
    order.push(describe("callback"));
  });
});

process.on("exit", () => {
  exiting = true;
  process.nextTick(() => order.push(describe("dropped")));
  hook.disable();
  console.log(order.join("\n"));
});
