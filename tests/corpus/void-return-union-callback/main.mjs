// A callback registration whose function answers `void | Effect`: the
// `return resume(...)` branches answer undefined in Node, and the union's
// other branch carries its value. The read of the returned value matches.
const log = [];
/** @typedef {{ value: number }} Effect */
/**
 * @param {(resume: (effect: Effect) => void) => void | Effect} register
 * @returns {void | Effect}
 */
function callback(register) {
  return register((effect) => {
    log.push(effect.value);
  });
}
const result = callback((resume) => {
  if (log.length > 0) return resume({ value: 1 });
  return { value: 2 };
});
console.log("result", result, "log", log.join(","));
const result2 = callback((resume) => {
  return resume({ value: 3 });
});
console.log("result2", result2, "log", log.join(","));
