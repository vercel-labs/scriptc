// A regex split stored in a string[] record field keeps its capture facts at
// the iteration: the field's provenance is lost, so the callback takes the
// undefined-safe path Node's forEach delivers instead of a strict read.
export {}

type Holder = { parts: string[] }
const holder: Holder = { parts: "b".split(/(a)?(b)/) }
holder.parts.forEach((part) => {
  console.log(part === undefined ? "undefined" : part.length)
})
