// Reading a loading member as a value evaluates the receiver exactly once, as
// Node does: a helper returning a Module runs its effects, and one that
// throws throws, before the prototype's member is answered. A CommonJS
// program, because the `module` global it hands back only exists there.
'use strict';

let effects = 0;

/** @returns {ScriptcModule} */
function view() {
  effects += 1;
  return module;
}

console.log(typeof view().require, effects);
console.log(typeof view().require, effects);

/** @returns {ScriptcModule} */
function throwing() {
  throw new Error('boom');
}

try {
  console.log(typeof throwing().require, effects);
} catch (error) {
  console.log(error.message, effects);
}
