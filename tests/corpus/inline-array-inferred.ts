// Array fields of ProgramLifetime classes keep their elements in the
// instance when the whole program shows that the field is written once in
// the constructor and never read by identity, with no InlineArray
// annotation. Reads that index the field, read its length or iterate it
// load the elements from the instance; reads that pass the array on give an
// array of them. Outputs are the same under Node and natively.
import type { ProgramLifetime } from "@scriptc/types";

class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
}

class Stable implements ProgramLifetime {
  readonly pos: number;
  readonly items: readonly Item[];
  constructor(pos: number, items: readonly Item[]) {
    this.pos = pos;
    this.items = items;
  }
}

class Flagged extends Stable {
  readonly flags: number;
  constructor(pos: number, items: readonly Item[], flags: number) {
    super(pos, items);
    this.flags = flags;
  }
}

function sum(list: Stable): number {
  let total = list.pos;
  const items = list.items;
  for (let i = 0; i < items.length; i++) total += items[i]!.id;
  for (const item of list.items) total += item.id;
  return total;
}

const one = new Stable(1, [new Item(10), new Item(20)]);
const two = new Flagged(2, [new Item(30)], 7);
console.log(sum(one), sum(two), one.items.length, two.flags);
console.log(one.items.map((item) => item.id).join(","));
console.log(JSON.stringify(one.items));
console.log(one.items.slice(1).length);

// An array the caller keeps before the constructor gets it: this field
// stays an ordinary array, so later writes to it are visible through it.
class Kept implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
const shared = [new Item(40)];
const sharedList = new Kept(shared);
shared.push(new Item(50));
console.log(sharedList.items.length);

// A field whose reads are compared by identity stays an ordinary array, so
// both reads give the same array.
class Compared implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}
const a = new Compared([new Item(60)]);
const b = new Compared([new Item(70)]);
console.log(a.items === b.items);

// An ordinary array of instances still behaves as an array.
const plain: Item[] = [];
plain.push(new Item(80));
plain.push(new Item(90));
console.log(plain.length, plain[0]!.id, [...plain].length);
