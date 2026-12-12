// A terminal that hangs up under the program: setRawMode's refused termios
// call reaches stdin's 'error' listeners as Node's ErrnoException, both the
// `once` listener with no parameters and a typed one, and it leaves isRaw and
// rawMode as they were. tty.isatty keeps probing the descriptor, so it
// answers false once the terminal is gone while process.stdin.isTTY keeps the
// answer its stream started with. The same callback is registered with `on`
// and with `once`: only the `once` registration leaves after the first
// failure, so the callback still runs on the second and third.
import { isatty } from "node:tty"

const state = (): string =>
  `${String(process.stdin.isTTY)} ${String(isatty(0))} ${String(process.stdin.isRaw)} ${String(process.stdin.rawMode)}`

process.stdout.write(`start ${state()}\n`)

const shared = (): void => {
  process.stdout.write("shared fired\n")
}
process.stdin.on("error", shared)
process.stdin.once("error", shared)
process.stdin.on("error", (error: Error) => {
  const failure = error as Error & { code?: string; syscall?: string }
  process.stdout.write(
    `on ${failure.name} ${String(failure.code)} ${failure.message} ${String(failure.syscall)}\n`,
  )
})
process.stdout.write("ready\n")
setTimeout(() => {
  process.stdin.setRawMode("raw")
  process.stdout.write(`after1 ${state()}\n`)
  process.stdin.setRawMode("raw")
  process.stdout.write(`after2 ${state()}\n`)
  process.stdin.setRawMode("raw")
  process.stdout.write(`after3 ${state()}\n`)
  process.stdin.setRawMode(false)
  process.stdout.write(`after4 ${state()}\n`)
}, 200)
