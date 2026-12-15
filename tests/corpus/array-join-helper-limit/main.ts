// A helper that joins keeps its caller's catch: a join past the maximum
// string length throws Node's RangeError, and an element's ToString may
// throw. Both cross the helper boundary.
class Bad {
  toString(): string {
    throw new Error("boom")
  }
}
function joinAll(parts: string[]): string {
  return parts.join(",")
}
const sparse: string[] = []
sparse.length = 3000000000
try {
  console.log("joined", joinAll(sparse).length)
} catch (error) {
  console.log("oversized", (error as Error).name, (error as Error).message)
}
const parts: string[] = []
const write = parts as any
write.push(new Bad())
try {
  console.log("joined", joinAll(parts).length)
} catch (error) {
  console.log("conversion", (error as Error).message)
}
