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

export function inSetEach(text: string): number {
  const seen = new Set<string | undefined>();
  text.split(" ").forEach((piece) => {
    seen.add(piece);
  });
  return seen.size;
}

// Escaping pieces: the callback keeps every piece in an array.
export function keptEach(text: string): number {
  const kept: string[] = [];
  text.split(" ").forEach((piece) => {
    kept.push(piece);
  });
  return kept.join("|").length;
}

export function keptOf(text: string): number {
  const parts = text.split(" ");
  const kept: string[] = [];
  for (const piece of parts) {
    kept.push(piece);
  }
  return kept.join("|").length;
}
