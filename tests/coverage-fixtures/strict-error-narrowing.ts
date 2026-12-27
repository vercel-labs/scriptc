export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
export function guarded(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
export function negated(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.message
}
message(new Error("probe"))
guarded(null)
negated(7)
