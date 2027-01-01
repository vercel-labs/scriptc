// An element write beyond the length of an array held by an object field,
// through a local alias of that field, leaves holes in the field's array.
// A copy of the field keeps the holes, so an inferred field would trap when
// the constructor copies it; it stays an ordinary array instead.
import type { ProgramLifetime } from "@scriptc/types";

class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}

class List implements ProgramLifetime {
  readonly items: readonly Item[];
  constructor(items: readonly Item[]) {
    this.items = items;
  }
}

class Holder {
  items: Item[] = [new Item(1), new Item(2)];
}

const holder = new Holder();
const alias = holder.items;
alias[5] = new Item(3);
const list = new List(holder.items.slice());
console.log(
  list.items.length,
  2 in list.items,
  5 in list.items,
  list.items[5]!.id,
);
