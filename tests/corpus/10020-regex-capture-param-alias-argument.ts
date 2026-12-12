// An aliased string[] parameter passed on to another function keeps its regex
// capture facts: the callee's comparisons and callback reads see the unmatched
// group as undefined, as Node does, instead of a strict read that aborts.
export {}

function show(parts: string[]): void {
  parts.forEach((part) => {
    if (part === undefined) console.log("undefined")
    else console.log("length", part.length)
  })
}

function hand(parts: string[]): void {
  const local = parts
  show(local)
}

hand("b".split(/(a)?(b)/))
