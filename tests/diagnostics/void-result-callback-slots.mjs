// A void-typed callback's answer read through every shape that stores it:
// a member, an element, a Map entry, a destructured binding and an alias.

const isOne = (x) => x === 1;

const member = {
  /** @type {(x: number) => void} */
  cb: (x) => x === 1,
};
console.log("member", Boolean(member.cb(1)), Boolean(member.cb(2)));

/** @type {Array<(x: number) => void>} */
const fns = [(x) => x === 2];
console.log("element", Boolean(fns[0](2)), Boolean(fns[0](1)));

/** @type {Map<string, (x: number) => void>} */
const handlers = new Map();
handlers.set("check", (x) => x === 3);
console.log("map", Boolean(handlers.get("check")(3)), Boolean(handlers.get("check")(1)));

const { cb } = member;
console.log("destructured", Boolean(cb(1)), Boolean(cb(2)));

const alias = member.cb;
console.log("alias", Boolean(alias(1)), Boolean(alias(2)));

let held;
held = member.cb(1);
console.log("held", Boolean(held));
held = member.cb(2);
console.log("held", Boolean(held));

/** @type {any} */
const loose = member.cb(1);
/** @type {unknown} */
const seen = member.cb(2);
console.log("any", Boolean(loose), Boolean(seen));

console.log("literal", Boolean(isOne(1)), Boolean(isOne(2)));
