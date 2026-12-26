// A `string[]` parameter can be a regex split result: returning it, or
// returning a local alias of it, keeps the unmatched capture groups'
// undefined at the call site. The explicit comparison and the callback over
// the parts both see it, as they do for a split built at the call.
export {}

function lengthOf(part: string): number {
  return part.length
}

function pass(xs: string[]): string[] {
  return xs
}

function alias(xs: string[]): string[] {
  const local = xs
  return local
}

const returned = pass("b".split(/(a)?(b)/))
console.log("returned is undefined", returned[1] === undefined)
returned.forEach((part: string) => {
  console.log("returned value", String(part))
  try {
    console.log("returned length", lengthOf(part))
  } catch (error) {
    console.log("returned threw", (error as Error).message)
  }
})

const aliased = alias("b".split(/(a)?(b)/))
console.log("aliased is undefined", aliased[1] === undefined)
aliased.forEach((part: string) => {
  console.log("aliased value", String(part))
  try {
    console.log("aliased length", lengthOf(part))
  } catch (error) {
    console.log("aliased threw", (error as Error).message)
  }
})
