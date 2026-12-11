// The Promise constructor calls its executor's resolve as a plain function,
// so storing it in a slot with a different signature wraps it in a static
// adapter under --strict.
interface Waiter {
  waiting: ((line: string) => void) | null
}

function nextLine(): Promise<string | null> {
  const waits: Waiter = { waiting: null }
  return new Promise<string | null>((resolve) => {
    waits.waiting = resolve
  })
}

nextLine()
