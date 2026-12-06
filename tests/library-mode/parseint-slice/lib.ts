// parseInt over slices of every row, in a library build: the UTF-16 bounds
// are parsed in place and the pieces come from the streamed split loop.

export function total(text: string): number {
  const rows = text.split(";");
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const comma = row.indexOf(",");
    sum += parseInt(row.slice(0, comma), 10);
    sum += parseInt(row.slice(comma + 1), 10);
  }
  return sum;
}

export function wide(text: string): number {
  return parseInt(text.substring(1, text.length - 1), 10);
}

// A substring range that splits an astral pair: substring's clamp and swap
// must still apply in the fallback, so both parses answer 1.
export function astralSplit(): number {
  const text = "1\u{1f600}2";
  return parseInt(text.substring(-1, 2), 10) + parseInt(text.substring(2, 0), 10);
}
