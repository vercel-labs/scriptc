// An operation without a result, such as `reader.cancel()` through an untyped
// reader, fulfills its promise without a value. Typed code that takes the
// promise as a `Promise<any>` reads undefined from it in every way, whether it
// settled before that code took it or after.
import { inspect } from "node:util";

function cancel(): any {
  const reader: any = new Response("hello").body!.getReader();
  return reader.cancel();
}

const never = new Promise<any>(() => {});
const uses: [string, (promise: Promise<any>) => Promise<unknown>][] = [
  ["await", async (promise) => await promise],
  ["race", async (promise) => await Promise.race([promise, never])],
  ["all", async (promise) => {
    const [value] = await Promise.all([promise, 1]);
    return value;
  }],
  ["any", async (promise) => await Promise.any([never, promise])],
  ["all settled", async (promise) => {
    const [result] = await Promise.allSettled([promise]);
    return result.status === "fulfilled" ? `fulfilled ${result.value}` : "rejected";
  }],
  ["then", async (promise) => await promise.then((value) => typeof value)],
  ["chain", async (promise) => await promise.then((value) => value).then((value) => [value].length)],
  ["catch", async (promise) => await promise.catch(() => "caught")],
  ["finally", async (promise) => await promise.finally(() => {})],
  ["resolve", async (promise) => await Promise.resolve(promise)],
  ["returned", async (promise) => await (async () => promise)()],
  ["resolved with", async (promise) => await new Promise<any>((resolve) => resolve(promise))],
  ["twice", async (promise) => `${await promise} ${await promise}`],
  ["field", async (promise) => JSON.stringify({ value: await promise, other: 1 })],
  ["fallback", async (promise) => (await promise) ?? "fallback"],
  ["generator", async (promise) => {
    async function* values(): AsyncGenerator<any> {
      yield promise;
      yield await promise;
    }
    const seen: string[] = [];
    for await (const value of values()) seen.push(String(value));
    return seen.join();
  }],
];

for (const [name, use] of uses) {
  const late = await use(cancel());
  const settled: Promise<any> = cancel();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  console.log(name, late, await use(settled));
}

const held: any = cancel();
await held;
console.log(inspect([held]));
