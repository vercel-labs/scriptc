import { createHook, executionAsyncId } from "node:async_hooks";

let promiseInits = 0;
let thenableInits = 0;
const hook = createHook({
  init(_id: number, type: string, _trigger: number, resource: unknown): void {
    if (type !== "PROMISE") return;
    promiseInits++;
    if (typeof (resource as { then?: unknown }).then === "function") thenableInits++;
  },
});
hook.enable();

async function inner(value: string): Promise<string> {
  await null;
  return value;
}

async function outer(): Promise<string> {
  const first = await inner("a");
  const second = await inner(`${first}b`);
  return second;
}

async function directChain(): Promise<void> {
  const value = await outer();
  const after = executionAsyncId();
  console.log("direct", value, typeof after === "number");
}

async function typedPayloads(): Promise<void> {
  const buffered: any = Promise.resolve(Buffer.from("hi"));
  const value: any = await buffered;
  console.log("buffered await", typeof value);
  const list: any = Promise.resolve([1, 2]);
  const gotList: any = await list;
  console.log("list await", typeof gotList);
  const record: any = Promise.resolve({ a: 1 });
  const gotRecord: any = await record;
  console.log("record await", typeof gotRecord);
}

async function main(): Promise<void> {
  await directChain();
  await typedPayloads();
  hook.disable();
  console.log("inits", promiseInits > 0, promiseInits === thenableInits);
}

void main();
