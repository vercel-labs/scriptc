// A for...of target naming a static member of the declaring class assigns
// that storage: a private static field keeps its field, and a static
// accessor runs its setter.
class Counter {
  static #total = 0;
  static get total(): number {
    return Counter.#total;
  }
  static fill(values: number[]): void {
    for (Counter.#total of values) {
    }
  }
}
Counter.fill([3, 7]);
console.log(Counter.total);

class Settable {
  static #raw = 0;
  static get total(): number {
    return Settable.#raw;
  }
  static set total(value: number) {
    Settable.#raw = value;
  }
  static fill(values: number[]): void {
    for (Settable.total of values) {
    }
  }
}
Settable.fill([4, 9]);
console.log(Settable.total);
