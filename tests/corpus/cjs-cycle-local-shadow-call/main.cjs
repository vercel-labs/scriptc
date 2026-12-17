// The exported function declares a local const that shadows a module-scope
// const; the read resolves to the local, which is initialized, so Node answers
// the local value even though the call runs while the module still evaluates.
exports.read = read;
const dep = require("./dep.cjs");
function read() {
  const LIMIT = 5;
  return LIMIT;
}
const LIMIT = 7;
