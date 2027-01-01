// Calling a split-returning function through a const identifier alias keeps
// the result's capture facts: the unmatched capture group is undefined at the
// call site, through the alias and through an alias of the alias.
export {}

function lengthOf(part: string): number {
  return part.length
}

function splitParts(text: string): string[] {
  return text.split(/(a)?(b)/)
}

const alias = splitParts
const second = alias

const direct = splitParts("b")
console.log("direct is undefined", direct[1] === undefined)

const parts = second("b")
console.log("alias is undefined", parts[1] === undefined)
parts.forEach((part: string) => {
  console.log("alias value", String(part))
  try {
    console.log("alias length", lengthOf(part))
  } catch (error) {
    console.log("alias threw", (error as Error).message)
  }
})
