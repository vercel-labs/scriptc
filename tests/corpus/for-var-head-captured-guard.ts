// A `var` in a for-of or for-in head is ONE function-scoped binding that the
// head writes on every iteration: every closure the loop creates reads the
// LAST element, so a guard that ran in the iteration which created the
// closure proves nothing about the value the closure later sees. A `const`
// head binds a fresh binding per iteration, and its closure keeps the value
// the guard approved.

function sharedValue(items: (string | undefined)[]): string {
  const readers: (() => string)[] = [];
  for (var value of items) {
    if (!value) continue;
    readers.push(() => typeof value);
  }
  return readers.map((read) => read()).join(",");
}

function assertedRead(items: (string | undefined)[]): string {
  const readers: (() => string)[] = [];
  for (var value of items) {
    if (value === undefined) continue;
    readers.push(() => String(value!.length));
  }
  const seen: string[] = [];
  for (const read of readers) {
    try {
      seen.push(read());
    } catch (error) {
      seen.push(error instanceof TypeError ? "TypeError" : "other");
    }
  }
  return seen.join(",");
}

function destructuredHead(entries: [string, number | undefined][]): string {
  const readers: (() => string)[] = [];
  for (var [name, count] of entries) {
    if (count === undefined) continue;
    readers.push(() => String(name) + "=" + String(count));
  }
  return readers.map((read) => read()).join(",");
}

function keyCaptured(table: Record<string, number>): string {
  const readers: (() => string)[] = [];
  for (var key in table) {
    if (table[key] === undefined) continue;
    readers.push(() => String(key));
  }
  return readers.map((read) => read()).join(",");
}

function assignedHead(items: (string | undefined)[]): string {
  var target: string | undefined;
  const readers: (() => string)[] = [];
  for (target of items) {
    if (!target) continue;
    readers.push(() => String(target));
  }
  return readers.map((read) => read()).join(",");
}

function perIteration(items: (string | undefined)[]): string {
  const readers: (() => string)[] = [];
  for (const value of items) {
    if (!value) continue;
    readers.push(() => String(value) + ":" + String(value.length));
  }
  return readers.map((read) => read()).join(",");
}

console.log("shared", sharedValue(["first", undefined, "third"]));
console.log("asserted", assertedRead(["first", undefined]));
console.log(
  "destructured",
  destructuredHead([
    ["a", 1],
    ["b", undefined],
    ["c", 3],
  ]),
);
console.log("key", keyCaptured({ one: 1, two: 2 }));
console.log("assigned", assignedHead(["first", undefined, "third"]));
console.log("per-iteration", perIteration(["first", undefined, "third"]));
