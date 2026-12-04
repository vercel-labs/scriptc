// In JavaScript `?.` short-circuits on the RUNTIME value whatever the
// declared type says: an indexed callable past the end of a typed array, or
// a missing key of a typed index signature, is undefined and the chain
// answers undefined instead of calling or reading through it.
/** @type {(() => { check(): string })[]} */
const validators = [() => ({ check: () => "ok" })];
console.log(validators[1]?.());
console.log(validators[1]?.().check());
console.log(validators[0]?.().check());

/** @type {Record<string, () => string>} */
const byKey = { present: () => "here" };
console.log(byKey["missing"]?.());
console.log(byKey["missing"]?.() ?? "none");
console.log(byKey["present"]?.());
