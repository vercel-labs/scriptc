// A generic rest-function value whose pin names the enclosing class's type
// parameter: inside an instantiation the parameter is bound, so the value
// monomorphizes (before the fix it was erased, and the erased instance's
// rest slot has no array form for an unknown element).
function tag<T>(first: T, ...rest: T[]): T[] {
  return [first, ...rest];
}

class Box<T> {
  readonly value: T;
  constructor(value: T) {
    this.value = value;
  }
  run(): T[] {
    const f = tag<T>;
    return f(this.value, this.value);
  }
}

console.log(new Box("a").run().join(","));
console.log(new Box(2).run().length);
