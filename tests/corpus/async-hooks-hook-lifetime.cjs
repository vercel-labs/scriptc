// A hook value's lifetime: enable() registers it and disable() unregisters
// it, a pass runs the hooks the enabled list held when it began, a hook
// re-enabled while the program still holds it runs again, a callback may
// disable other hooks and drop its own mid-dispatch, a dispatch nested inside
// a callback runs the list the outermost pass committed, and creating,
// enabling, disabling and dropping hooks in a loop keeps nothing.
'use strict';
const { createHook, AsyncResource } = require('async_hooks');

const seen = [];
let self;
let other;
let re;

self = createHook({
  init(id, type) {
    if (type !== 'Timeout') return;
    seen.push('self');
    self.disable();
    self = undefined; /* the program's only reference to this hook */
    other.disable();
  },
});
other = createHook({
  init(id, type) {
    if (type === 'Timeout') seen.push('other');
  },
});
re = createHook({
  init(id, type) {
    if (type === 'Timeout') seen.push('re');
  },
});

self.enable();
other.enable();
const timerA = setTimeout(() => {}, 1);
clearTimeout(timerA);
console.log('pass1:', seen.join(','));

re.enable();
const timerB = setTimeout(() => {}, 1);
clearTimeout(timerB);
console.log('pass2:', seen.join(','));

other.enable();
const timerC = setTimeout(() => {}, 1);
clearTimeout(timerC);
console.log('pass3:', seen.join(','));

let temporary = 0;
for (let i = 0; i < 50; i++) {
  const hook = createHook({
    init(id, type) {
      if (type === 'Timeout') temporary++;
    },
  });
  hook.enable();
  hook.disable();
}
re.disable();
other.disable();
console.log('temporary:', temporary);

// A dispatch nested in a callback runs the list the outermost pass committed:
// with A and B enabled, A's init disables B, enables C and creates an inner
// resource, so B sees the inner resource and C does not.
const nested = [];
let hookA;
let hookB;
let hookC;
hookA = createHook({
  init(id, type) {
    if (type !== 'NestedOuter') return;
    nested.push('a');
    hookB.disable();
    hookC.enable();
    new AsyncResource('NestedInner');
  },
});
hookB = createHook({
  init(id, type) {
    if (type === 'NestedOuter') nested.push('b:outer');
    if (type === 'NestedInner') nested.push('b:inner');
  },
});
hookC = createHook({
  init(id, type) {
    if (type === 'NestedOuter') nested.push('c:outer');
    if (type === 'NestedInner') nested.push('c:inner');
  },
});
hookA.enable();
hookB.enable();
new AsyncResource('NestedOuter');
hookA.disable();
hookC.disable();
console.log('nested:', nested.join(','));
