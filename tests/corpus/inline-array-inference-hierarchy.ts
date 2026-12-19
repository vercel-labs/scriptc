// Two array fields in one ProgramLifetime hierarchy: the layout holds one
// inline array field per hierarchy, so at most one of them may be inferred.
// The other keeps an ordinary array, and the derived constructor still fills
// the base's field.
import type { ProgramLifetime } from "@scriptc/types";

class Item implements ProgramLifetime {
  readonly id: number;
  constructor(id: number) {
    this.id = id | 0;
  }
}

class Base implements ProgramLifetime {
  readonly first: readonly Item[];
  constructor(first: readonly Item[]) {
    this.first = first;
  }
}

class Sub extends Base {
  readonly second: readonly Item[];
  constructor(first: readonly Item[], second: readonly Item[]) {
    super(first);
    this.second = second;
  }
}

const sub = new Sub([new Item(1)], [new Item(2), new Item(3)]);
console.log(
  sub.first.length,
  sub.second.length,
  sub.first[0]!.id,
  sub.second[0]!.id,
  sub.second[1]!.id,
);
