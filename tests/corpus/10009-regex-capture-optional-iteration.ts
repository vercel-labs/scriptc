// A non-participating capture group reads as undefined. Iterating a match
// array still sees that (a match array is dense: every position is present,
// some as undefined), so the callback observes the value: a typed callee
// that reads it throws Node's own TypeError, with Node's message.
export {}

function lengthOf(part: string): number {
  return part.length
}

function visit(label: string, m: RegExpExecArray | null): void {
  if (m === null) return
  m.forEach((part: string) => {
    console.log(label, "value", String(part))
    try {
      console.log(label, "length", lengthOf(part))
    } catch (error) {
      console.log(label, "threw", (error as Error).message)
    }
  })
}

visit("const", /(a)?(b)/.exec("b"))
visit("param", /(a)?(b)/.exec("b"))

const parts = "b".split(/(a)?(b)/)
parts.forEach((part: string) => {
  console.log("split", "value", String(part))
  try {
    console.log("split", "length", lengthOf(part))
  } catch (error) {
    console.log("split", "threw", (error as Error).message)
  }
})
