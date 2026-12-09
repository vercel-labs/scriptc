/** @param {string} value @returns {number} */
export function countKeys(value) {
  return Object.keys(Object(JSON.parse(value))).length;
}
