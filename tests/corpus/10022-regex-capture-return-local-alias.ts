// A helper that returns a local alias of its parameter keeps the capture facts
// of each call: two return branches calling it with different arguments both
// carry their values, so the regex branch's unmatched group is undefined.
export {}

function pass(xs: string[]): string[] {
  const local = xs
  return local
}

function pick(flag: boolean): string[] {
  if (flag) return pass(["a", "b"])
  return pass("b".split(/(a)?(b)/))
}

const parts = pick(false)
console.log(parts[1] === undefined)
parts.forEach((part) => {
  console.log(part === undefined ? "undefined" : part.length)
})
