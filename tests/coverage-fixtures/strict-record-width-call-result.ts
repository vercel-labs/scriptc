// A call whose declared function returns the same const record literal
// answers its receiver-free function fields, so the caller's width copy stays
// static under --strict.
interface Slot {
  f: (x: number, y: number) => number
}

function scale(x: number): number {
  return x * 2
}

function make() {
  const rec = { f: scale, extra: "kept" }
  return rec
}

function take(slot: Slot): number {
  return slot.f(4, 9)
}

const made = make()
console.log("call", take(made))
