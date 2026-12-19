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
