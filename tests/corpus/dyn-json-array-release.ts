// JSON.parse builds a checked-dynamic array tree, read through an untyped
// value and released when the function returns.
function make(): number {
  const parsed: any = JSON.parse('[{"n":1},{"n":2}]');
  return parsed.length;
}
console.log(make());
