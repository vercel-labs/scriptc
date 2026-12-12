// A tuple's length through an optional chain is its run-time length; a fixed
// tuple folds to its arity, an optional or rest element keeps the actual one.
type OptionalPair = [number, number?];
function read(pair: OptionalPair | undefined): number | undefined {
  return pair?.length;
}
console.log(read([7]), read([7, 8]), read(undefined));
const one: OptionalPair = [7];
console.log(one?.length);
const list: [number, ...number[]] = [1, 2, 3];
console.log(list?.length);
const fixed: [number, number] = [4, 5];
console.log(fixed?.length);
