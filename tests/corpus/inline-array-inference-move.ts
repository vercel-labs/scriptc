// A helper moves its parameter into a field, but the caller keeps the array
// and appends to it: the field must stay an ordinary array, so the field and
// the caller see the same array, as under Node.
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

function make(items: readonly Item[]): List {
  return new List(items);
}

const shared = [new Item(1)];
const list = make(shared);
shared.push(new Item(2));
console.log(list.items.length, list.items[1]!.id);
