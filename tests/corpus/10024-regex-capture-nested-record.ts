// A regex split reached through a nested record field: the innermost field's
// iteration reads the unmatched group as undefined, as Node does.
export {}

type Inner = { parts: string[] }
type Outer = { inner: Inner }
const outer: Outer = { inner: { parts: "b".split(/(a)?(b)/) } }
outer.inner.parts.forEach((part) => {
  console.log(part === undefined ? "undefined" : part.length)
})
