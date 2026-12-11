// Array.of and Array.from on an Array subclass declared inside a function:
// the species result is built from the class alone, and a function-local
// class is constructed from the class value of its evaluation, which these
// calls do not carry.
function build(): number[] {
  class Row extends Array<number> {}
  return Row.of(1, 2, 3);
}

function copy(values: number[]): number[] {
  class Row extends Array<number> {}
  return Row.from(values);
}

console.log(build().length, copy([1, 2]).length);
