// A quoted destructuring key holding an embedded NUL keeps every byte of the
// key in V8's nullish TypeError: Node names 'a\0b', not 'a'. The key reaches
// the message builder as a length-prefixed string, so the truncation a C
// string would cause does not happen; JSON.stringify keeps the comparison
// byte-exact and the printed length shows the whole key.
'use strict';

function report(label, fn) {
  try {
    fn();
    console.log(label, 'no throw');
  } catch (e) {
    console.log(label, e.name + ': ' + JSON.stringify(e.message), e.message.length);
  }
}

// The declaration form, from a null and an undefined literal source.
report('decl-null', () => {
  const { "a\u0000b": x } = null;
  console.log(x);
});
report('decl-undefined', () => {
  const { "a\u0000b": x } = undefined;
  console.log(x);
});
// The declaration form from a nullish binding.
const empty = null;
report('decl-binding', () => {
  const { "a\u0000b": x } = empty;
  console.log(x);
});
// The assignment form, from a nullish binding and from an inline call.
report('assign-binding', () => {
  let x;
  ({ "a\u0000b": x } = empty);
  console.log(x);
});
report('assign-call', () => {
  let x;
  ({ "a\u0000b": x } = (() => undefined)());
  console.log(x);
});
// A non-nullish source reads the same key.
let kept = 0;
({ "a\u0000b": kept } = { "a\u0000b": 7 });
console.log('read', kept);
const { "c\u0000d": read } = { "c\u0000d": 8 };
console.log('read', read);
