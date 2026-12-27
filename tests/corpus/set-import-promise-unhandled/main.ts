// @exit: 1
const pending = new Set<Promise<unknown>>()
pending.add(import('./dep.mjs'))
console.log('start')
