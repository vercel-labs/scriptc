// Class fields typed `any` that a method updates with numbers in a loop,
// read and written by typed functions too: typed reads convert the
// field's word back to a value, typed writes store numbers, strings and
// objects, and the values keep their identity and kind across both sides.
class Counter {
  total: any;
  last: any;
  constructor(start: any) {
    this.total = start;
    this.last = undefined;
  }
  add(n: any, times: any): this {
    for (let i = 0; i < times; i++) this.total += n;
    this.last = n;
    return this;
  }
}

function untypedLoop(c: any, rounds: any): any {
  for (let i = 0; i < rounds; i++) c.add(i % 4, 2);
  return c.total;
}

function typedRead(c: Counter): string {
  const t: unknown = c.total;
  return typeof t + ":" + String(t);
}

function typedWrite(c: Counter, value: number | string | object): void {
  c.total = value;
}

const c = new Counter(0);
console.log(untypedLoop(c, 1000), typedRead(c));
typedWrite(c, 2.5);
console.log(untypedLoop(c, 10), typedRead(c), c.last);
typedWrite(c, "s");
console.log(untypedLoop(c, 3), typedRead(c));
const box = { n: 1 };
typedWrite(c, box);
console.log(c.total === box, typedRead(c));
typedWrite(c, -0);
console.log(Object.is(c.total, -0), typedRead(c));
const counters: Counter[] = [];
for (let i = 0; i < 8; i++) counters.push(new Counter(i));
let grand = 0;
for (let r = 0; r < 500; r++) grand += untypedLoop(counters[r % 8]!, 3);
console.log(grand, counters.map((k) => typedRead(k)).join(" "));
const json: string = JSON.stringify(counters[1]);
console.log(json);
