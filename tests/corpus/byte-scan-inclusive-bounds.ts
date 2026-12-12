// Count and find loops whose bound is the view's length, inclusive or past
// it, over byte views and strings. The vector chunks stop at the last whole
// chunk inside the view; the scalar loop takes the rest, so a lane load never
// reads past the allocation and `b[len]` keeps its JS answer.

function countZeroInclusive(b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i <= b.length; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}

function findZeroInclusive(b: Uint8Array): number {
  for (let i = 0; i <= b.length; i++) {
    const v = b[i]!;
    if (v === 0) return i;
  }
  return -1;
}

function countPast(b: Uint8Array, extra: number): number {
  let count = 0;
  for (let i = 0; i < b.length + extra; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}

function countCharInclusive(text: string, code: number): number {
  let count = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === code) count++;
  }
  return count;
}

function findCharInclusive(text: string, code: number): number {
  for (let i = 0; i <= text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === code) return i;
  }
  return -1;
}

// The reported repro: a 31-byte view of a 32-byte zero buffer.
const buffer = new Uint8Array(32);
const view = buffer.subarray(0, 31);
console.log("zeros", countZeroInclusive(view), "find", findZeroInclusive(view));

// A view that ends exactly at its allocation: one lane past the view is one
// past the allocation, which the sanitized lane must also reject.
for (const len of [15, 16, 17, 31, 32, 33, 47, 63]) {
  const exact = new Uint8Array(len);
  console.log("exact", len, countZeroInclusive(exact), findZeroInclusive(exact), countPast(exact, 1));
}

for (const len of [0, 1, 15, 16, 17, 31, 32, 33, 47, 48, 63, 64, 65]) {
  const backing = new Uint8Array(80);
  backing[3] = 7;
  const slice = backing.subarray(2, 2 + len);
  console.log(
    "sized",
    len,
    countZeroInclusive(slice),
    findZeroInclusive(slice),
    countPast(slice, 0),
    countPast(slice, 1),
    countPast(slice, 5),
  );
}

for (const n of [0, 1, 15, 16, 17, 31, 32, 33]) {
  let text = "";
  for (let i = 0; i < n; i++) text += i % 5 === 0 ? "x" : "a";
  console.log(
    "text",
    n,
    countCharInclusive(text, 120),
    findCharInclusive(text, 120),
    countCharInclusive(text, 97),
  );
}
