// A crash handler's `error instanceof Error ? error.message : String(error)`
// compiles statically: the narrowed branch reads the message, and the other
// branch's ToString is a boundary (the value cannot be an Error there).
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
function guarded(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
console.log(
  "message",
  message(new Error("boom")),
  message("plain"),
  message(42),
  message(null),
  message(undefined),
  message(true),
  message({ toString() { return "object" } }),
)
console.log("guarded", guarded(new Error("again")), guarded("text"), guarded(7))

process.on("uncaughtException", (error: unknown) => {
  console.log("caught", message(error))
})
throw new Error("uncaught")
