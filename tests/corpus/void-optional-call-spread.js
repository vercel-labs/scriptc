/** @type {((...a: number[]) => void) | null} */
const cb = null;
/** @returns {void} */
function run(...args) {
  return cb?.(...args);
}
console.log("r", run(1, 2));
