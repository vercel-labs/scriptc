// An optional void call keeps its guard: with the callee absent the call is
// not made and the result is undefined, exactly as Node answers.
/** @type {(() => void) | null} */
const cb = null;
/** @returns {void} */
function run() {
  return cb?.();
}
console.log("result", run());
