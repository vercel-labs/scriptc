// A const alias of a string[] parameter that received a regex split keeps the
// parameter's capture facts: iteration over the alias reads unmatched groups
// as the undefined Node delivers, not as a strict read that aborts.
export {}

function each(parts: string[]): void {
  const local = parts
  local.forEach((part) => {
    console.log(part === undefined ? "undefined" : part.length)
  })
}

each("b".split(/(a)?(b)/))
