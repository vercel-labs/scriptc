// The exported function is called during the cycle and uses only function-local
// const and let bindings: they are initialized before the call reads them, so
// Node answers the call and the compiled program matches.
exports.read = read;
const dep = require("./dep.cjs");
function read() {
  const base = 20;
  let extra = 1;
  extra = extra + 1;
  return base + extra;
}
