// Node removes a module from the cache when its evaluation throws, so a
// require whose error the program catches evaluates the module again when
// it runs a second time. Without graph metadata the compiled run-once guard
// must clear itself on the failure the same way.
'use strict';

const state = require('./state.cjs');

for (let attempt = 0; attempt < 2; attempt += 1) {
  try {
    require('./throws.cjs');
  } catch (error) {
    if (error instanceof Error) console.log('caught', error.message);
  }
}

console.log('attempts', state.count());
