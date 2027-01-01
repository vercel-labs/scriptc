// An unrelated module: its regex captures may be undefined, but that fact
// belongs to its match arrays alone.
export function scanKeys(lines: readonly string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    const match = /^(\w+):(\w+)$/.exec(line)
    if (match) out.push(`${match[1] ?? ""}=${match[2] ?? ""}`)
  }
  return out
}
