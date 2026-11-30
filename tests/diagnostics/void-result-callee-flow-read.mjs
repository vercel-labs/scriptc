/**
 * Callee-flow forms where a void-typed alternative cannot be carried: a
 * conditional/logical/comma callee choice, a tagged template, and a getter
 * that returns the call's answer.
 */
/** @type {() => void} */ const value = () => 42;
const other = () => 7;
const pick = true;
console.log((pick ? value : other)());
console.log((value || other)());
console.log((0, value)());
/** @type {(s: TemplateStringsArray) => void} */ const tag = (s) => s[0].length;
console.log(tag`ab`);
const box = { get v() { return value(); } };
console.log(box.v);
