// process.stdin.setRawMode(mode) on a piped stdin: Node's stdin is a Socket
// without the method, so a plain call evaluates the callee and then its
// mode argument in source order and throws the is-not-a-function TypeError
// afterwards. A throwing argument replaces that TypeError. The alias form
// names the alias in the message. The terminal arm (the mode switch and its
// return value) cannot run under the piped harness.
const input = process.stdin
const order: string[] = []

function mode(label: string, value: boolean): boolean {
  order.push(`mode ${label}`)
  console.log("evaluate", label)
  return value
}

function failing(label: string): boolean {
  order.push(`failing ${label}`)
  console.log("evaluate", label)
  throw new RangeError(`${label} failed`)
}

function report(label: string, error: unknown): void {
  const failure = error as NodeJS.ErrnoException
  console.log(label, failure.name, String(failure.code), failure.message)
}

if (process.stdin.isTTY) {
  console.log("unexpected: harness stdin is a TTY")
} else {
  try {
    input.setRawMode(mode("alias", false))
    console.log("unexpected: aliased call returned")
  } catch (error) {
    report("alias", error)
  }
  try {
    process.stdin.setRawMode(mode("direct", true))
    console.log("unexpected: direct call returned")
  } catch (error) {
    report("direct", error)
  }
  try {
    input.setRawMode(failing("alias-argument"))
    console.log("unexpected: aliased throwing call returned")
  } catch (error) {
    report("alias-throwing", error)
  }
  try {
    process.stdin.setRawMode(failing("direct-argument"))
    console.log("unexpected: direct throwing call returned")
  } catch (error) {
    report("direct-throwing", error)
  }
  console.log("order", order.join(","))
  console.log("alive")
}
