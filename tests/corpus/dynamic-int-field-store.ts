// A number field written through an untyped value keeps its 32-bit storage
// while every store it can receive holds an int32; a field that can receive
// a fraction or a value past the int32 range keeps Node's value, and both
// paths print the same thing.
class IntRange {
  pos: number;
  end: number;
  start: number;
  length: number;
  slots: number[];

  constructor(pos: number, end: number, items: number[], start = 0, length = -1) {
    this.pos = pos | 0;
    this.end = end | 0;
    this.slots = items;
    this.start = start | 0;
    const count = length < 0 ? items.length : length;
    this.length = count | 0;
  }

  at(index: number): number {
    return this.slots[this.start + (index | 0)]!;
  }
}

class LooseRange {
  pos: number;
  end: number;
  size: number;

  constructor(pos: number, end: number, size = -1) {
    this.pos = pos | 0;
    this.end = end | 0;
    this.size = size | 0;
  }
}

const items: number[] = [];
for (let i = 0; i < 1000; i++) items.push(i % 7);
const range = new IntRange(0, 1000, items);

// Every store the field can receive is an int32: the loop bound reads the
// field as an integer.
const view: any = range;
view.length = 1000;
let total = 0;
for (let i = 0; i < range.length; i++) total += range.at(i);
console.log("int stores", total, range.length, view.length);

// A negative int32 still fits the slot.
view.length = -3;
console.log("negative", range.length);

// A fractional store, a value past the int32 range, -0 and NaN all keep
// Node's value.
const loose = new LooseRange(0, 4, 4);
const untyped: any = loose;
untyped.size = 2.5;
console.log("fraction", loose.size, JSON.stringify(loose.size));
untyped.size = 2 ** 32 + 0.5;
console.log("wide", loose.size);
untyped.size = -0;
console.log("negative zero", Object.is(loose.size, -0), loose.size);
untyped.size = NaN;
console.log("nan", Number.isNaN(loose.size));

// Reflection sees the instance's own fields.
console.log(JSON.stringify(Object.keys(range).sort()));
console.log(String(range.length), typeof range.length);
console.log(JSON.stringify(Object.keys(loose).sort()), typeof loose.size);
