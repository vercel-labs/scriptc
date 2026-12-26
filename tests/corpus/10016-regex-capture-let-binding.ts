// A `let` binding can hold a regex split result just as a `const` can: its
// unmatched capture groups are still undefined, both when the declaration
// gives it the value and when a later assignment does. A callback over the
// parts must see `string | undefined`, so a typed callee that reads a part
// throws Node's own TypeError instead of being compiled as a string read.
export {}

function lengthOf(part: string): number {
  return part.length
}

function visit(label: string, parts: string[]): void {
  parts.forEach((part: string) => {
    console.log(label, "value", String(part))
    try {
      console.log(label, "length", lengthOf(part))
    } catch (error) {
      console.log(label, "threw", (error as Error).message)
    }
  })
}

let fromDeclaration = "b".split(/(a)?(b)/)
visit("let", fromDeclaration)

let reassigned: string[] = []
reassigned = "b".split(/(a)?(b)/)
visit("assigned", reassigned)
