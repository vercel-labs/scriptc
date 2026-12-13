/** @param {number} n */
function takesNumber(n) {
  if (typeof n !== "number") throw new TypeError("needs a number");
  return n;
}
/** @template T @param {T} v @returns {number | string} */
export function through(v) {
  try {
    return takesNumber(v);
  } catch (e) {
    return e.name;
  }
}
