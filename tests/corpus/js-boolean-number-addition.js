// Boolean operands contribute 0 or 1 to JavaScript numeric addition.
console.log("constants", 1 + true, false + 2, true + false, false + false);

function sizes(dtlen, ftlen, c, oc) {
  // Shapes used by fflate: a comparison, chained comparisons and a union
  // whose false arm contributes zero. Consume the sums as numbers too.
  const count = (c > 127) + (c > 223) + (c > 239);
  const size = 1 + (dtlen < ftlen);
  const offset = 12 + (oc == -2 && 8);
  const values = [10, 20, 30, 40];
  return [size, count, values[count], offset, offset * 2, typeof count].join();
}
console.log("sizes", sizes(1, 2, 240, -2), sizes(2, 1, 65, 0));

function sides(flag, number) {
  const left = flag > 0;
  return [left + number, number + left, left + (number > 0)].join();
}
console.log("sides", sides(1, 2.5), sides(0, -2.5));
function leftUnion(value) {
  return (value > 0 && 8) + 1;
}
console.log("left union", leftUnion(1), leftUnion(0));

/** @returns {number} */
function numericResult(value) {
  return 1 + (value > 0);
}
/** @param {number} value */
function double(value) {
  return value * 2;
}
console.log("typed result", double(numericResult(1)), double(numericResult(0)));
console.log("special", true + NaN, false + Infinity, Object.is(false + -0, -0));

let effects = "";
function flag() {
  effects += "b";
  return true;
}
function number() {
  effects += "n";
  return 2;
}
console.log("order", flag() + number(), number() + flag(), effects);

let reads = 0;
const box = {
  get flag() {
    reads++;
    return false;
  },
};
console.log("getter", 3 + box.flag, reads);

// String addition keeps concatenating; BigInt still rejects a boolean.
console.log("strings", "x" + true, false + "y");
try {
  console.log(1n + true);
} catch (error) {
  console.log("bigint", error instanceof TypeError);
}
