// A call whose declared function returns the same const record literal
// answers that record's receiver-free function fields: the caller's width
// copy adapts them without a dynamic receiver and still runs what Node runs.
interface Slot {
  f: (x: number, y: number) => number
}

function scale(x: number): number {
  return x * 2
}

function make() {
  const rec = { f: scale, extra: "kept" }
  if (process.argv.length > 64) return rec
  return rec
}

function take(slot: Slot): number {
  return slot.f(4, 9)
}

const made = make()
console.log("call", take(made), Object.keys(made).join(","))
