// A regex split stored as a Map value: reading it back and iterating it keeps
// the unmatched group's undefined, as Node's Map does.
export {}

const map = new Map<string, string[]>()
map.set("k", "b".split(/(a)?(b)/))
map.get("k")!.forEach((part) => console.log(part === undefined ? "undefined" : part.length))
