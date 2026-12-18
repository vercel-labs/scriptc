// A class with a numeric index signature: the signature declares no storage;
// the instance's own property table answers numeric keys as ordinary
// properties, and `length` is a declared field. Reads of a missing index are
// undefined, and writes store the value as given.
class Numbers {
  [index: number]: number;
  length = 0;
  constructor(values: number[]) {
    this.length = values.length;
    for (let i = 0; i < values.length; i++) (this as any)[i] = values[i];
  }
  at(index: number): number | undefined {
    return index >= 0 && index < this.length ? (this as any)[index] : undefined;
  }
}

const numbers = new Numbers([10, 20]);
console.log(numbers[0], numbers[1], numbers[2], numbers.length, numbers.at(1));
numbers[2] = 30;
numbers.length = 3;
console.log(numbers[2], numbers[5], numbers.length, numbers.at(2));
numbers.length = 1;
console.log(numbers[1], numbers.length);
