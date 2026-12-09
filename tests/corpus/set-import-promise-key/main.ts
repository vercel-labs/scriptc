const mod = import('./dep.mjs')
const pending = new Set<Promise<unknown>>()
pending.add(mod)
console.log(pending.has(mod), pending.delete(mod))
