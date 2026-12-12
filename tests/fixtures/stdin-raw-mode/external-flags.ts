// process.stdin's terminal state under an outside hand: the harness turns
// ECHO on and off between calls. A repeat 'raw' leaves the flags alone, as
// libuv returns at once when the terminal is already in that mode, and the
// snapshot taken at each entry keeps an outside -echo through the next
// raw/cooked cycle.
const line = (label: string): void => {
  process.stdout.write(
    `step${label} ${String(process.stdin.rawMode)} ${String(process.stdin.isRaw)}\n`,
  )
}

process.stdin.setEncoding("utf8")
process.stdin.setRawMode("raw")
line("1")

let pending = ""
let step = 1
process.stdin.on("data", (chunk: string) => {
  pending += chunk
  while (pending.includes("\n") && step < 5) {
    pending = pending.slice(pending.indexOf("\n") + 1)
    step++
    if (step === 2) {
      process.stdin.setRawMode("raw")
      line("2")
    } else if (step === 3) {
      process.stdin.setRawMode(false)
      line("3")
    } else if (step === 4) {
      process.stdin.setRawMode("raw")
      line("4")
    } else {
      process.stdin.setRawMode(false)
      line("5")
    }
  }
})
