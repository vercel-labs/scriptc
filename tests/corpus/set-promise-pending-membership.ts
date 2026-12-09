function check(pending: Set<Promise<unknown>>, task: Promise<void>): boolean {
  return pending.has(task)
}

const pending = new Set<Promise<unknown>>()
const task = new Promise<void>(() => {})
pending.add(task)

const before = process.memoryUsage().rss
for (let i = 0; i < 400000; i++) pending.has(task)
const sameSiteGrown = process.memoryUsage().rss - before

// The call boundary and the callee's key site both widen the same pending
// promise; the cached view is reused across calls.
for (let i = 0; i < 50000; i++) check(pending, task)

console.log(pending.has(task), sameSiteGrown < 64 * 1024 * 1024)
