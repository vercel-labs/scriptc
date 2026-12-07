const pending = new Set<Promise<unknown>>()
const task = new Promise<void>(() => {})
pending.add(task)
const before = process.memoryUsage().rss
for (let i = 0; i < 500000; i++) pending.has(task)
const grown = process.memoryUsage().rss - before
console.log(pending.has(task), grown < 64 * 1024 * 1024)
