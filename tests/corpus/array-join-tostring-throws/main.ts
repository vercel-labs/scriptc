// A join whose element's ToString throws ends the join with that exception
// pending. The compiled call polls it and the catch handler runs; the
// partially built result must not survive the throw (the sanitized lane's
// RC audit at exit catches one leaked string per run).
class Bad {
  toString(): string {
    throw new Error("boom")
  }
}
const bad = new Bad()
const parts: string[] = []
const write = parts as any
write.push(bad)
let caught = 0
for (let i = 0; i < 200; i++) {
  try {
    parts.join(",")
  } catch (error) {
    if ((error as Error).message === "boom") caught++
  }
}
console.log("caught", caught)
