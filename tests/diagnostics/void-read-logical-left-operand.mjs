/** @returns {void} */
function deny() { return true; }
/** @param {() => void} cb */
function wrapper(cb) {
  return cb() && console.log("ran");
}
wrapper(deny);
console.log("done");
