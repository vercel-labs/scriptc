// Object destructuring ASSIGNMENT from an inline function call: the call is the
// statement's single source, every target reads that one result, and a nullish
// result throws V8's TypeError naming the source as "(intermediate value)(...)".
'use strict';

function unsigned(lo, hi) {
  ({ lo, hi } = function (a, b) { return { lo: a >>> 0, hi: b >>> 0 } }(lo, hi));
  return `${lo}:${hi}`;
}
console.log(unsigned(-1, 2));

// An arrow IIFE source, with a renamed target.
let a = 0;
let renamed = 0;
({ a, b: renamed } = ((x, y) => ({ a: x + 1, b: y + 1 }))(1, 2));
console.log(a, renamed);

// The source expression evaluates exactly once.
let calls = 0;
let lo = 0;
let hi = 0;
({ lo, hi } = function (x, y) { calls += 1; return { lo: x, hi: y }; }(7, 8));
console.log(lo, hi, calls);

// The assignment's value is the call's result, so it chains and reads.
let first = 0;
const read = ({ first } = function () { return { first: 3 }; }());
console.log(first, read.first);

// A default fires on an absent member of the same single result.
let present = 0;
let absent = 'unset';
({ present, absent = 'dflt' } = function () { return { present: 5 }; }());
console.log(present, absent);

// Array destructuring takes the same inline-call source.
let x = 0;
let y = 0;
[x, y] = function (one, two) { return [two, one]; }(1, 2);
console.log(x, y);

// The declaration form reads the inline call the same way.
const { d } = function () { return { d: 4 }; }();
console.log(d);

// A nullish result throws Node's TypeError before any target assigns, and the
// message names the inline call.
let kept = 'kept';
try {
  ({ kept } = function () { return null; }());
  console.log('unreachable');
} catch (e) {
  console.log(e.name + ': ' + e.message);
}
try {
  ({ kept } = (() => undefined)());
  console.log('unreachable');
} catch (e) {
  console.log(e.name + ': ' + e.message);
}
console.log(kept);

// A quoted first key names itself in the nullish message, exactly as V8
// prints it, and reads its member on a non-nullish result.
let quoted = '';
let numeric = 0;
try {
  ({ 'quoted': quoted } = (() => null)());
  console.log('unreachable');
} catch (e) {
  console.log(e.name + ': ' + e.message);
}
// A numeric first key spells its canonical ToPropertyKey form ("1.50" is
// the key "1.5") in the message and at the read.
try {
  ({ 1.50: numeric } = (() => undefined)());
  console.log('unreachable');
} catch (e) {
  console.log(e.name + ': ' + e.message);
}
({ 'quoted': quoted, 1.50: numeric } = (() => ({ quoted: 'q', '1.5': 1.5 }))());
console.log(quoted, numeric);

// A computed first key keeps the bare source-only message form.
let computed = 'kept';
try {
  ({ ['quoted']: computed } = (() => null)());
  console.log('unreachable');
} catch (e) {
  console.log(e.name + ': ' + e.message);
}
console.log(computed);
