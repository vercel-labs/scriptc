// A fresh copy that keeps the holes of a sparse array must not be inferred
// into an inline array field: the constructor copies the elements whole.
// The field stays an ordinary array and the holes read as Node does.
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

const sparse = new Array<Item>(3);
sparse[1] = new Item(7);
const list = new List(sparse.slice());
console.log(
  list.items.length,
  0 in list.items,
  1 in list.items,
  2 in list.items,
  list.items[1]!.id,
);
