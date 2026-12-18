// A record width copy converts a function field's signature per call. A
// field whose value never reads `this` (a declared function whose body has no
// receiver lookup) converts without a dynamic receiver; one that does read
// `this` keeps the receiver Node gives the copied record's method call.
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

interface Named {
  read: () => string
}

function readName(this: { name: string }): string {
  return this.name
}

function takeNamed(sink: Named): string {
  return sink.read()
}

const named = { read: readName, name: "the record" }
console.log("receiver", takeNamed(named))
