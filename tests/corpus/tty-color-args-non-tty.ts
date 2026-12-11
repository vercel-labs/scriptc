// On a piped stream Node's process.stdout has no color methods: a plain call
// still evaluates its arguments in source order (including a throwing
// argument) before the is-not-a-function TypeError, while an optional call
// skips them and answers undefined.
const out = process.stdout
const events: string[] = []

function arg(label: string, value: object): object {
  events.push(`arg ${label}`)
  return value
}
function boom(): object {
  events.push("boom")
  throw new Error("boom")
}

try {
  out.getColorDepth(arg("depth", {}))
  console.log("depth", "returned")
} catch (error) {
  console.log("depth", (error as Error).message)
}
try {
  out.hasColors(16, arg("colors", {}))
  console.log("colors", "returned")
} catch (error) {
  console.log("colors", (error as Error).message)
}
try {
  out.getColorDepth(boom())
  console.log("boom", "returned")
} catch (error) {
  console.log("boom", (error as Error).message)
}
const optionalDepth = out.getColorDepth?.(arg("optional", {}))
const optionalColors = out.hasColors?.(arg("optional-count", {}) as unknown as number)
console.log("optional", optionalDepth, optionalColors)
console.log("events", events.join(","))
