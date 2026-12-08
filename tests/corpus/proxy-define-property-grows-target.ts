// A defineProperty trap may ADD properties to its target during the trap,
// growing the target's dictionary. The runtime must not hold a descriptor
// pointer across the call: this row runs under the sanitized lane, where the
// stale read was a use-after-free.
const target: Record<string, number> = { size: 1 };
const proxy = new Proxy(target, {
  defineProperty(t: any, key: any, descriptor: any): any {
    for (let i = 0; i < 100; i++) t["extra" + i] = i;
    return Reflect.defineProperty(t, key, descriptor);
  },
});
proxy.size = 2;
console.log(target.size, Object.keys(target).length, target["extra99"]);
