'use strict';
const { AsyncResource, createHook } = require('node:async_hooks');
const events = [];
const hook = createHook({
  destroy() {
    events.push('destroy');
  },
});
hook.enable();
const resource = new AsyncResource('PROBE');

// The dynamic member path: a receiver the file does not type, so the call
// goes through the runtime's dynamic dispatch rather than the lowered one.
function destroyDynamic(value) {
  value.emitDestroy();
}
destroyDynamic(resource);

setImmediate(() => {
  console.log(events.join(','));
  hook.disable();
});
