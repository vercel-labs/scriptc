import { AsyncLocalStorage } from "node:async_hooks";

const als = new AsyncLocalStorage<{ id: string }>();
const seen: string[] = [];

async function disposeUnder(): Promise<void> {
  const stack = new AsyncDisposableStack();
  stack.defer(async () => {
    await null;
    seen.push("async-first " + (als.getStore()?.id ?? "none"));
  });
  stack.defer(async () => {
    await null;
    seen.push("async-second " + (als.getStore()?.id ?? "none"));
  });
  stack.defer(() => {
    seen.push("sync " + (als.getStore()?.id ?? "none"));
  });
  await stack.disposeAsync();
  seen.push("after-dispose " + (als.getStore()?.id ?? "none"));
}

async function main(): Promise<void> {
  await als.run({ id: "request" }, async () => {
    await disposeUnder();
  });
  console.log(seen.join(","));
  console.log("outside", als.getStore()?.id ?? "none");
}

main().then(() => console.log("done"));
