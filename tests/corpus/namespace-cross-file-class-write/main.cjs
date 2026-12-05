// The module object holds one writable property: another file's
// `state.Cls = state.Sub` makes the later static call reach Sub's member,
// so the read must be the namespace object's property at run time.
const state = require('./state.cjs');
console.log(state.Cls.who());
state.Cls = state.Sub;
console.log(state.Cls.who());
