// A function typed `string[]` can return a regex split result, so its
// unmatched capture groups are undefined at the call site too: a callback
// over the parts and an explicit undefined comparison must see them. The
// fact follows a forwarder and an expression-bodied arrow as well.
export {}

function splitParts(text: string): string[] {
  return text.split(/(a)?(b)/)
}

function forward(text: string): string[] {
  return splitParts(text)
}

const splitArrow = (text: string): string[] => text.split(/(a)?(b)/)

function lengthOf(part: string): number {
  return part.length
}

const parts = splitParts("b")
console.log("second is undefined", parts[1] === undefined)
parts.forEach((part: string) => {
  console.log("value", String(part))
  try {
    console.log("length", lengthOf(part))
  } catch (error) {
    console.log("threw", (error as Error).message)
  }
})

const forwarded = forward("b")
console.log("forwarded is undefined", forwarded[1] === undefined)

const arrow = splitArrow("b")
console.log("arrow is undefined", arrow[1] === undefined)
