'use strict';
const async_hooks = require('node:async_hooks');

// A callbacks object that is not an inline literal takes the object form:
// members it omits read as absent, and createHook must accept that.
const callbacks = {
  init() {},
};
const hook = async_hooks.createHook(callbacks);
hook.enable();

Promise.resolve(42).then(() => {
  console.log('promise');
  hook.disable();
  console.log('done');
});
