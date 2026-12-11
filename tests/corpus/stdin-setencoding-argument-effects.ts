// A setEncoding argument whose type is the literal "utf8" still evaluates:
// an authorizing helper's side effect and throw happen before the native
// stdin call, for both the process.stdin spelling and a stored stdin value.
const input = process.stdin
const events: string[] = []

function aliasEncoding(): "utf8" {
  events.push("alias")
  return "utf8"
}
function directEncoding(): "utf8" {
  events.push("direct")
  return "utf8"
}
function deniedEncoding(): "utf8" {
  events.push("denied")
  throw new Error("encoding denied")
}

input.setEncoding(aliasEncoding())
process.stdin.setEncoding(directEncoding())
try {
  input.setEncoding(deniedEncoding())
  console.log("denied", "returned")
} catch (error) {
  console.log("denied", (error as Error).message)
}
console.log("events", events.join(","))
