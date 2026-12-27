// A stdin-typed receiver expression is evaluated once per property read,
// even for members answered without reading the descriptor.
function getInput(): typeof process.stdin {
  console.log("recv input")
  return process.stdin
}
const holder = {
  get input(): typeof process.stdin {
    console.log("recv getter")
    return process.stdin
  },
}

console.log("values", getInput().readableLength, getInput().isRaw)
console.log("getter values", holder.input.readableLength, holder.input.isRaw)
