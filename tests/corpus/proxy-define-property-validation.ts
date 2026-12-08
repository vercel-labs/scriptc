// A no-set-trap Proxy assignment is OrdinarySet with the Proxy as Receiver:
// the final define goes through the Proxy's defineProperty trap, which can
// accept or reject the update. Strict code throws on a rejected write.
const target: { size: number } = { size: 1 };
const log: string[] = [];
const proxy = new Proxy(target, {
  defineProperty(t: any, key: any, descriptor: any): any {
    log.push(`${String(key)}=${String(descriptor.value)}`);
    return descriptor.value === 2 && Reflect.defineProperty(t, key, descriptor);
  },
});
proxy.size = 2;
console.log("accepted", target.size, log.join(","));
try {
  proxy.size = 3;
  console.log("rejected silently", target.size);
} catch (error) {
  console.log("threw", (error as Error).name, (error as Error).message, target.size);
}
console.log(log.join(","));
