// A destructuring assignment writes the same positional reads a pattern
// declaration binds, so a position the source can leave missing stores
// undefined in a binding the checker types without it. The swap through a
// short array is the shape #5493 reported; the source can be the array
// itself, a literal holding the read, a parenthesized one, or a nested
// pattern's position. A rest group keeps its own fresh array either way.

function swap(xs: number[]): void {
  let [a, b] = xs;
  [a, b] = [b, a];
  console.log(a, b);
}

function fromLiteral(xs: number[]): void {
  let first = 0;
  [first] = [xs[1]];
  console.log(first);
}

function fromParenthesized(xs: number[]): void {
  let first = 0;
  [first] = ([xs[1]]);
  console.log(first);
}

function fromArray(xs: number[]): void {
  let only = 0;
  [only] = xs;
  console.log(only);
}

function defined(xs: number[]): void {
  let first = 0;
  [first] = [xs[0]];
  console.log(first, first + 1);
}

function nested(xs: number[]): void {
  let head = 0;
  let inner = 0;
  [head, [inner]] = [93, [xs[1]]];
  console.log(head, inner);
}

function rest(xs: [number]): void {
  let first = 0;
  let tail: number[] = [];
  [first, ...tail] = xs;
  console.log(first, tail.length);
}

function restLiteral(): void {
  let first = 0;
  let tail: number[] = [];
  [first, ...tail] = [7];
  console.log(first, tail.length);
}

function restSpare(): void {
  let first = 0;
  let tail: number[] = [];
  [first, ...tail] = [1, 2, 3];
  console.log(first, tail.length, tail.join("-"));
}

function restNested(xs: number[]): void {
  let first = 0;
  let second = 0;
  [...[first, second]] = [xs[1], 4];
  console.log(first, second);
}

function restHoldsMissing(xs: number[]): void {
  let tail: number[] = [];
  [...tail] = [xs[1]];
  console.log(tail.length, tail[0]);
}

const numbers: number[] = [7];
const [absent] = [numbers[1]];
const [hole] = [,];
console.log(absent, hole);

swap([1, 2]);
swap([3]);
fromLiteral([3]);
fromLiteral([8, 9]);
fromParenthesized([]);
fromArray([]);
fromArray([4]);
defined([7]);
nested([]);
rest([7]);
restLiteral();
restSpare();
restNested([]);
restHoldsMissing([]);
