// Native consumers that hand a void-typed call's answer straight to a
// promise resolution, a stored field or an entry: Node keeps the value, and
// the carrier passes it through.

/** @type {(h: () => void) => () => void} */
const forward = (h) => h;

const value = forward(() => 42);

new Promise((resolve) => resolve(value())).then((v) => console.log("executor", v));

const record = { answer: value() };
console.log("record", record.answer);

const map = new Map();
map.set("answer", value());
console.log("map", map.get("answer"));

const set = new Set();
set.add(value());
console.log("set", set.values().next().value);

async function run(h) {
  return h();
}
run(value).then((v) => console.log("async", v));
