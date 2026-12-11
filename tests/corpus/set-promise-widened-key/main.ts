const pending = new Set<Promise<unknown>>()
const task: Promise<void> = Promise.resolve()
pending.add(task)
console.log(pending.has(task), pending.delete(task), pending.size)
