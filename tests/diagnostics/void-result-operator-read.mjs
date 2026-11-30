/**
 * A void-typed call's answer used as an arithmetic or comparison operand:
 * the checker types the call void, so the operator is refused rather than
 * reading an erased value.
 */
/**
 * @param {() => void} cb
 */
function get(cb) {
  return cb;
}
console.log(get(() => 42)() + 1);
console.log(get(() => 42)() < 5);
