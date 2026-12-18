// A function whose only uses are references the old check missed still
// counts as referenced: the void-read refusal inside it must fire.
/** @type {() => void} */
const value = () => 42;

function byTypeof() { return Boolean(value()); }
console.log("t", typeof byTypeof);

function byComputedKey() { return Boolean(value()); }
const key = "byComputedKey";
const holder = { [key]: byComputedKey };
console.log("k", Boolean(holder[key]));

function byClassField() { return Boolean(value()); }
class C { field = byClassField; }
console.log("c", Boolean(new C().field()));

function byDefault() { return Boolean(value()); }
const { at = byDefault } = {};
console.log("d", Boolean(at()));
