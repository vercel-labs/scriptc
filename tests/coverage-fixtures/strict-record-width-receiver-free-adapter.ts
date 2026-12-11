// A record width copy converts a function field whose value never reads
// `this` without a dynamic call receiver, so the adapter stays static under
// --strict.
interface Scaled {
  f: (x: number, y: number) => number
}

function scale(x: number): number {
  return x * 2
}

function takeScaled(sink: Scaled): number {
  return sink.f(4, 9)
}

const scaled = { f: scale, extra: "kept" }
console.log("receiver-free", takeScaled(scaled))
