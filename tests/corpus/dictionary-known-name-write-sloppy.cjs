// A sloppy-mode dictionary write to a frozen object is silently ignored
// (Node's [[Set]] answer in sloppy code), and the write still takes the
// static tier through the sloppy boundary helper.
/** @param {{[key: string]: any}} d */
function write(d) {
  d.added = 2;
}
const frozen = Object.freeze({ fixed: 1 });
write(frozen);
console.log(frozen.added);
