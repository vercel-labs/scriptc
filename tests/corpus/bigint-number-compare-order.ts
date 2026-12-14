// A relational comparison between a number and a BigInt evaluates its
// operands left to right, and `number < bigint` is the order-sensitive
// direction: the comparison takes the BigInt operand first, so a number left
// operand whose evaluation is observable (a call, or a read the BigInt
// operand may write) must still run before the right one.
const log: string[] = [];
function num(tag: string, value: number): number {
  log.push(tag);
  return value;
}
function big(tag: string, value: bigint): bigint {
  log.push(tag);
  return value;
}

// Both operands are calls: the number runs first.
console.log("calls", num("n", 3) < big("b", 5n), log.join(","));
log.length = 0;
console.log("calls-lte", num("n", 5) <= big("b", 5n), log.join(","));
log.length = 0;
console.log("calls-gt", num("n", 6) > big("b", 5n), log.join(","));
log.length = 0;
console.log("calls-gte", num("n", 4) >= big("b", 5n), log.join(","));
log.length = 0;

// The mirror direction keeps its order too: the BigInt operand is on the
// left, so it runs first on its own.
console.log("mirror", big("b", 5n) > num("n", 3), log.join(","));
log.length = 0;

// A BigInt operand that writes the variable the number side reads: Node reads
// the number before the call runs, so the comparison sees the old value.
let held = 1;
function setHeld(): bigint {
  held = 100;
  return 5n;
}
console.log("write-var", held < setHeld(), held);
held = 1;
console.log("write-var-lte", held <= setHeld(), held);

// The same through a readable field.
const box = { n: 2 };
function setField(): bigint {
  box.n = 900;
  return 5n;
}
console.log("write-field", box.n < setField(), box.n);

// A compound number read is evaluated before the BigInt operand too, so the
// comparison sees the value Node reads rather than one the call just wrote.
held = 1;
console.log("compound-var", held + 1 < setHeld(), held);
held = 1;
console.log("compound-var-gte", held + 1 >= setHeld(), held);
console.log("compound-field", box.n + 1 < setField(), box.n);

// The held value keeps its fraction; nothing narrows it on the way.
let fraction = 1.5;
function setFraction(): bigint {
  fraction = 100.5;
  return 2n;
}
console.log("compound-fraction", fraction + 0.25 < setFraction(), fraction);

// A compound number operand whose own evaluation calls out stays first even
// when the BigInt side only reads.
let ticks = 0;
function tick(): number {
  ticks = ticks + 1;
  return ticks;
}
const five = 5n;
console.log("compound-call", tick() + 1 < five, tick() + 1 <= five, ticks);

// A number read whose own evaluation is a call stays first even when the
// BigInt side only reads.
const reads: number[] = [7, 8];
let cursor = 0;
function nextRead(): number {
  const value = reads[cursor] ?? 0;
  cursor = cursor + 1;
  return value;
}
const plain = 9n;
console.log("read-then-plain", nextRead() < plain, nextRead() > plain, cursor);

// NaN never orders against a BigInt, and the number side still evaluated.
log.length = 0;
const nan = num("nan", NaN);
console.log("nan", nan < big("b", 5n), log.join(","));

// A pure pair keeps comparing as before, in both directions.
const count = 4;
const limit = 5n;
console.log("pure", count < limit, count <= limit, limit > count, limit >= count);
