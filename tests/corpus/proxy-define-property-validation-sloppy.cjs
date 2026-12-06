// The same validating defineProperty trap in sloppy code: the rejected
// update is ignored, the accepted one lands on the target.
const target = { size: 1 };
const log = [];
const proxy = new Proxy(target, {
  defineProperty(t, key, descriptor) {
    log.push(`${String(key)}=${String(descriptor.value)}`);
    return descriptor.value === 2 && Reflect.defineProperty(t, key, descriptor);
  },
});
proxy.size = 2;
proxy.size = 3;
console.log(log.join(","), target.size);
