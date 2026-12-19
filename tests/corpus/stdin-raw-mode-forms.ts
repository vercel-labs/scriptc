const show = (value: unknown): string => String(value)

function report(label: string, run: () => void): void {
  try {
    run()
    console.log(label, "returned")
  } catch (error) {
    const failure = error as Error
    console.log(label, failure.name, failure.message)
  }
}

console.log("isTTY", show(process.stdin.isTTY))
console.log("rawMode", show(process.stdin.rawMode))
console.log("isRaw", show(process.stdin.isRaw))

const input = process.stdin
console.log("method", typeof input.setRawMode)
console.log("alias rawMode", show(input.rawMode))

report("raw", () => process.stdin.setRawMode("raw"))
report("io", () => process.stdin.setRawMode("io"))
report("true", () => process.stdin.setRawMode(true))
report("alias raw", () => input.setRawMode("raw"))
report("trivia", () => process /* gap */ .stdin . setRawMode("raw"))
// A computed mode keeps its name check, and a boolean-or-string union is the
// same decision made at the call.
const chosen: "raw" | "io" = process.argv[2] === "io" ? "io" : "raw"
report("chosen", () => process.stdin.setRawMode(chosen))
const mixed: "raw" | false = process.argv[2] === "raw" ? "raw" : false
report("mixed", () => process.stdin.setRawMode(mixed))

// An untyped caller's value takes the same member check.
function untypedSetRawMode(stream: any, mode: any): void {
  stream.setRawMode(mode)
}
report("untyped bogus", () => untypedSetRawMode(process.stdin, "bogus"))
console.log("after rawMode", show(process.stdin.rawMode))
