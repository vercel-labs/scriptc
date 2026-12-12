// Array destructuring walks the array ITERATOR, which latches: a step that
// finds its index past the end answers undefined for every later position,
// however much an earlier default's side effects grew the source. A
// positional read would see the grown array instead — a default that pushes
// to the source must not surface at a later position.

function push(xs: string[], v: string): string {
  xs.push(v);
  return v;
}

// The default grows an empty source: the position after it is undefined,
// even though the source now holds one element.
const grown: string[] = [];
const [first = push(grown, "a"), second] = grown;
console.log(first, second, grown.join(","), grown.length);

// Growing past the next position's index does not feed that position
// either, and a later DEFAULT still fires (JS binds undefined there).
const twice: string[] = [];
const [x = (twice.push("1"), twice.push("2"), "d"), y = "e"] = twice;
console.log(x, y, twice.join(","), twice.length);

// The rest tail drains what the iterator yielded — nothing, once done.
const tailSource: string[] = [];
const [head = push(tailSource, "h"), ...tail] = tailSource;
console.log(head, JSON.stringify(tail), tailSource.length);

// A source that already holds the position keeps the element and never
// runs the default, so the positions after it read normally.
const present: string[] = ["p"];
const [p1 = push(present, "unused"), p2 = push(present, "p2")] = present;
console.log(p1, p2, present.join(","), present.length);

// Destructuring ASSIGNMENT reads the same way.
let q1 = "";
let q2: string | undefined = "kept";
const assigned: string[] = [];
[q1 = push(assigned, "q"), q2] = assigned;
console.log(q1, q2, assigned.length);

// A member target's default grows the source between the reads too.
interface Box {
  v: string;
  w: string | undefined;
}
const box: Box = { v: "", w: "kept" };
const memberSource: string[] = [];
[box.v = push(memberSource, "m"), box.w] = memberSource;
// Read through a parameter: the checker narrows `box.w` to the element type
// after the assignment, where Node holds undefined.
function showBox(b: Box, n: number): void {
  console.log(b.v, b.w, n);
}
showBox(box, memberSource.length);

// A nested pattern's default grows the source it is destructured from, and
// the outer position after it stays undefined. (The element type admits
// undefined, which is what the position holds.)
const nestedSource: (string | undefined)[] = [];
const [[n1 = push2(nestedSource), n2] = []] = [nestedSource];
console.log(n1, n2, nestedSource.length);

// A loop head's pattern latches per iteration.
const lists: string[][] = [[], ["l"]];
for (const [m1 = push(lists[0]!, "z"), m2] of lists) console.log(m1, m2, lists[0]!.length);

// Pure defaults cannot grow the source and keep reading positions as they
// are.
const pureSource: number[] = [7];
const [n3 = 1, n4 = 2, n5] = pureSource;
console.log(n3, n4, n5);

// An explicitly undefined element shares the default's arm and the latch.
const holes: (string | undefined)[] = [undefined];
const [u1 = push2(holes), u2] = holes;
function push2(xs: (string | undefined)[]): string {
  xs.push("u");
  return "u";
}
console.log(u1, u2, holes.length);

// The effectful element's own step latches before its default runs: with an
// empty source, growing it past the next index still leaves the next
// position undefined, so its default fires.
const pastNext: number[] = [];
const [g1 = (pastNext.push(1, 2), 0), g2 = 99] = pastNext;
console.log(g1, g2, pastNext.length);

// The same in destructuring assignment.
let h1 = -1;
let h2 = -1;
const pastNextAssigned: number[] = [];
[h1 = (pastNextAssigned.push(1, 2), 0), h2 = 99] = pastNextAssigned;
console.log(h1, h2, pastNextAssigned.length);

// A default that runs while the iterator is still in range (an explicit
// undefined element) leaves it live: the rest drains what the default
// appended.
const liveTail: (string | undefined)[] = [undefined, "t1"];
const [t0 = push2(liveTail), ...liveRest] = liveTail;
console.log(t0, JSON.stringify(liveRest), liveTail.length);

// An assignment target's reference is evaluated before its iterator step,
// so an index expression that grows the source feeds that same position.
const stepSource: string[] = [];
const sink: string[] = [""];
let afterStep: string | undefined = "kept";
function stepIndex(): number {
  stepSource.push("s");
  return 0;
}
[sink[stepIndex()], afterStep] = stepSource;
console.log(sink.join(","), afterStep, stepSource.length);

// A computed index-signature key also runs once before its iterator step.
const keySource: string[] = [];
const dictionary: { [key: string]: string } = { slot: "" };
let keyCalls = 0;
function growingKey(): string {
  keyCalls += 1;
  keySource.push("key");
  return "slot";
}
[dictionary[growingKey()], afterStep] = keySource;
console.log(dictionary["slot"], afterStep, keySource.length, keyCalls);

function appendBeforeStep(xs: number[]): number {
  xs.push(10, 11, 12);
  return 0;
}

// A later reference runs even when a preceding position already saw done,
// but its appends cannot feed the final position.
const exhausted: number[] = [];
const numbers: number[] = [-1];
let firstNumber = -1;
[firstNumber = 0, numbers[appendBeforeStep(exhausted)] = 99] = exhausted;
console.log(firstNumber, numbers[0], exhausted.length);

// The same final target sees the append if the first position was in range.
const stillLive: number[] = [7];
[firstNumber = 0, numbers[appendBeforeStep(stillLive)] = 99] = stillLive;
console.log(firstNumber, numbers[0], stillLive.length);

// Elisions also step the iterator, including an elision before the latch's
// first read and one after an in-range position with an effectful default.
const leadingElision: number[] = [];
[, numbers[appendBeforeStep(leadingElision)] = 99] = leadingElision;
console.log(numbers[0], leadingElision.length);

const laterElision: number[] = [7];
[firstNumber = appendBeforeStep(laterElision), , numbers[appendBeforeStep(laterElision)] = 99] =
  laterElision;
console.log(firstNumber, numbers[0], laterElision.length);
