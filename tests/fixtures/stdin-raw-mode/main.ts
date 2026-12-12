// process.stdin.setRawMode and readStream.rawMode on a real terminal. The
// mode switch is libuv's uv_tty_set_mode, so the terminal driver shows it:
// 'raw' keeps output processing (a line feed becomes CR LF) and 'io' clears
// it (CFMAKERAW clears OPOST), while leaving raw mode restores the entry
// state. The sequence covers a mode the terminal is already in, a second
// entry after leaving, and 'raw' straight from 'io', whose recipe must start
// from the entry state rather than the 'io' one. tests/harness/
// stdin-raw-mode.test.ts runs this on a PTY under Node and as a binary.
const line = (label: string): void => {
  process.stdout.write(
    `${label} ${String(process.stdin.rawMode)} ${String(process.stdin.isRaw)}\n`,
  )
}

let step = 0
const set = (mode: boolean | "raw" | "io"): void => {
  step++
  process.stdin.setRawMode(mode)
  line(`${step} ${String(mode)}`)
}

set(false)
set("raw")
set("raw")
set("io")
set("io")
set("raw")
set(false)
set("raw")
set("io")
set(false)

// A cast's type is no proof of the value: the string that reaches the call
// is still checked, and a name that is no mode is Node's ERR_INVALID_ARG_VALUE.
const notAMode = (): string => "bogus"
try {
  process.stdin.setRawMode(notAMode() as "raw")
  line("11 returned")
} catch (error) {
  const failure = error as Error & { code?: string }
  process.stdout.write(`11 threw ${failure.name} ${String(failure.code)} ${failure.message}\n`)
}
line("12 after")
