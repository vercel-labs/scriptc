// Integer loop facts for `for (let i = 0; i < s.length; i++)`: the bound is a
// string's length, so counters and accumulators the loop increments stay
// exact integers. ASCII, BMP and surrogate-pair strings all take part.

function countInRange(s: string, lo: number, hi: number): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= lo && c <= hi) count++;
  }
  return count;
}

function sumCodes(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) total += s.charCodeAt(i);
  return total;
}

function lastMatch(s: string, target: number): number {
  let at = -1;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === target) at = i;
  }
  return at;
}

function boundedSteps(s: string): number {
  // A secondary cursor advanced in a nested loop bounded by the same length.
  let steps = 0;
  for (let i = 0; i < s.length; i++) {
    for (let j = 0; j < s.length - i && j < 3; j++) steps += j;
  }
  return steps;
}

function countEscapes(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32) count++;
  }
  return count;
}

function describe(s: string, label: string): void {
  console.log(label, s.length, countInRange(s, 65, 90), sumCodes(s), lastMatch(s, 122), boundedSteps(s), countEscapes(s));
}

describe("", "empty");
describe("abcXYZ", "ascii");
describe("café naïve", "bmp");
describe("😀a🙂b", "surrogate");
describe("a\"b\\c\nd\u0001e", "escapes");

let text = "";
for (let i = 0; i < 400; i++) {
  text += String.fromCharCode(32 + (i * 37) % 95);
  if (i % 29 === 0) text += "\"";
  if (i % 47 === 0) text += "\\";
}
describe(text, "generated");

// A mutable binding is still a string; rebinding it inside the loop means the
// length cannot bound the counter, and the program must stay exact.
let mutable = "mississippi";
let seen = 0;
for (let i = 0; i < mutable.length && i < 5; i++) {
  if (i === 2) mutable = "a shorter one";
  seen += mutable.charCodeAt(i) ?? 0;
}
console.log("mutable", mutable, seen);
