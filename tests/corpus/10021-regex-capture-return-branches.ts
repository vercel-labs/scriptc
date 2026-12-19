// Two return branches call the same helper with different arguments: the
// branch that carries a regex split keeps its capture facts, so its unmatched
// group reads as undefined instead of a strict read that aborts.
export {}

function pass(xs: string[]): string[] {
  return xs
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
