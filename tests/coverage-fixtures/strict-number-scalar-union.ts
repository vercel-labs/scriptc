export function scalar(value: string | number | boolean | null | undefined): number {
  return Number(value)
}
export function optional(raw: string | undefined): number {
  return raw === undefined ? NaN : Number(raw)
}
scalar("1")
optional("2")
