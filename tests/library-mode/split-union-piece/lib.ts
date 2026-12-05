// A split piece with an inferred `string | undefined` type is stored in a
// Set and used as a Map key. In a library build those collections represent
// the union as a tagged box, so the piece local must hold that box, not the
// raw string the streamed split cursor yields.

export function inSet(text: string): number {
  const parts = text.split(" ");
  const seen = new Set<string | undefined>();
  for (let i = 0; i < parts.length; i++) {
    const piece = parts[i];
    seen.add(piece);
  }
  return seen.size;
}

export function asKey(text: string): number {
  const parts = text.split(" ");
  const counts = new Map<string | undefined, number>();
  for (let i = 0; i < parts.length; i++) {
    const piece = parts[i];
    counts.set(piece, (counts.get(piece) ?? 0) + 1);
  }
  return counts.size;
}
