// The same surface reached through an untyped value on a PIPED stdin: the
// dynamic member read answers undefined, and a dynamic setRawMode call
// throws the same is-not-a-function TypeError the spelled call does — the
// member check comes before any mode string is read, so a bogus spelling
// reports the missing method too. Node's terminal arm is covered on a PTY by
// tests/harness/stdin-raw-mode.test.ts.
console.log("rawMode", String(process.stdin.rawMode))
console.log("method", typeof process.stdin.setRawMode)

const input = process.stdin
console.log("alias rawMode", String(input.rawMode))

for (const mode of ["raw", "io", "bogus", true, false, 0, null, undefined]) {
  try {
    input.setRawMode(mode)
    console.log("set", String(mode), "returned")
  } catch (error) {
    console.log("set", String(mode), error.name, error.message)
  }
}
console.log("after rawMode", String(input.rawMode))
