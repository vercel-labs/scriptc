// A flag a closure assigns guards an object spread. The checker still sees the
// literal the binding was declared with, so `flag && { ... }` is typed as the
// flag alone and the members never enter the literal's inferred shape; the
// value is the flag's at run time. A falsy flag contributes no keys and does
// not run the right operand, and a truthy one contributes its keys at the
// spread's own position.
'use strict';

let effects = 0;
function result(cancel) {
  let cancelled = false;
  function finish() {
    if (cancel) cancelled = true;
  }
  finish();
  return { start: 1, ...(cancelled && { cancelled: ++effects }), ok: true };
}
console.log(JSON.stringify(result(false)), effects);
console.log(JSON.stringify(result(true)), effects);

// The same guard shape over a number: 0 is falsy and spreads nothing.
let reads = 0;
function counted(mark) {
  let count = 0;
  function bump() {
    if (mark) count = 1;
  }
  bump();
  return { ...(count && { n: ++reads }), tail: 'x' };
}
console.log(JSON.stringify(counted(false)), reads);
console.log(JSON.stringify(counted(true)), reads);
