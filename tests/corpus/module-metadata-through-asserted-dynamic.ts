// A dynamic value asserted as a module reads its members off the value, as
// Node does. The assertion is erased: reading a member never checks the
// value as a module view first, so a plain object answers its own members
// and an absent one answers undefined.

const parsed = JSON.parse('{"filename":"a.js","load":7}') as NodeModule;
console.log(parsed.filename, parsed.load, parsed.id);

const missing = JSON.parse("{}") as NodeModule;
console.log(missing.filename, missing.load, missing._compile);
