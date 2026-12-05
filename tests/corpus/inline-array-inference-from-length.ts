// A mapper-less Array.from({ length: n }) builds an array whose slots are
// absent. A copy of it keeps them absent, so a field inferred from the copy
// would trap when the constructor copies the elements whole. The field stays
// an ordinary array, and lengths and presence read as under Node.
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

const sparse = Array.from<Item>({ length: 3 });
const list = new List(sparse.slice());
console.log(list.items.length, 0 in list.items, 2 in list.items);
