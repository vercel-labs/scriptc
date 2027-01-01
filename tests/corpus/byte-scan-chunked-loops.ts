// Count and early-exit find loops over strings and byte views, scanned in
// 16-lane chunks where the body is a pure predicate over the current code
// unit. Lengths around the chunk width, non-ASCII text, and odd `start`
// values all keep Node's answers.

function countEscapes(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32) count++;
  }
  return count;
}

function findEscape(s: string, start: number): number {
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32) return i;
  }
  return -1;
}

function countRanges(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122 && c !== 113) count++;
  }
  return count;
}

function findAny(s: string, first: number, second: number): number {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === first || c === second) return i;
  }
  return -1;
}

function countByteValues(b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < b.length; i++) {
    const v = b[i]!;
    if (v === 0 || v > 200 || v < 8) count++;
  }
  return count;
}

function findByteValue(b: Uint8Array, start: number): number {
  for (let i = start; i < b.length; i++) {
    const v = b[i]!;
    if (v >= 250) return i;
  }
  return -1;
}

// A loop the scan cannot take: the accumulator moves by two, and the body
// has an else branch.
function weightedCount(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 65) total += 2;
    else total += 1;
  }
  return total;
}

function makeText(n: number, kind: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    let c = 65 + (i % 26);
    if (i % 7 === 0) c = 34;
    else if (i % 11 === 0) c = 92;
    else if (i % 13 === 0) c = 10;
    if (kind === 1 && i % 5 === 0) c = 0x3b1; // BMP, not ASCII
    if (kind === 2 && i % 6 === 0) c = 0x1f600 % 0x10000; // a surrogate half
    parts.push(String.fromCharCode(c));
  }
  return parts.join("");
}

for (const n of [0, 1, 7, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 1000]) {
  for (const kind of [0, 1, 2]) {
    const s = makeText(n, kind);
    let walked = 0;
    let pos = 0;
    for (;;) {
      const at = findEscape(s, pos);
      if (at < 0) break;
      walked += at + 1;
      pos = at + 1;
    }
    console.log(
      n,
      kind,
      countEscapes(s),
      walked,
      countRanges(s),
      findEscape(s, 0),
      findEscape(s, -5),
      findEscape(s, n),
      findEscape(s, n + 10),
      findEscape(s, 0.5),
      findAny(s, 65, 92),
      weightedCount(s),
    );
  }
}

const bytes = new Uint8Array(300);
for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37) & 255;
console.log(
  "bytes",
  countByteValues(bytes),
  findByteValue(bytes, 0),
  findByteValue(bytes, 290),
  findByteValue(bytes, -2),
  findByteValue(bytes, 1000),
);
for (const n of [0, 1, 15, 16, 17, 31, 32, 33]) {
  const slice = bytes.subarray(0, n);
  console.log("sized", n, countByteValues(slice), findByteValue(slice, 0), findByteValue(slice, 3));
}
