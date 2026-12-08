// A regex split captured by a closure: the iteration inside the closure reads
// the unmatched group as undefined, as Node does.
export {}

const parts = "b".split(/(a)?(b)/)
const show = () => {
  parts.forEach((part) => console.log(part === undefined ? "undefined" : part.length))
}
show()
