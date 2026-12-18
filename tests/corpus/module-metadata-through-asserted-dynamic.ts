// A dynamic value asserted as a module reads its members off the value, as
// Node does. The assertion is erased: reading a member never checks the
// value as a module view first, so a plain object answers its own members
// and an absent one answers undefined.

const parsed = JSON.parse('{"filename":"a.js"}') as ScriptcModule;
console.log(parsed.filename, parsed.id);

const missing = JSON.parse("{}") as ScriptcModule;
console.log(missing.filename, typeof missing.require);
