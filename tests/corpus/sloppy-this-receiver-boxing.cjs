// ES2015 [[ThisMode]]: a sloppy function's this substitutes the global
// object for a missing receiver and boxes a primitive one (number, string,
// boolean), with a fresh wrapper per call and a stable binding inside the
// body. Objects pass through unchanged.
function who() {
  return this;
}
function show(label, value) {
  const received = who.call(value);
  const same = received === value;
  console.log(label, typeof received, same, same ? "same" : String(received.valueOf()));
}
show("number", 7);
show("string", "s");
show("boolean", true);
show("object", { a: 1 });
console.log(
  "null",
  who.call(null) === globalThis,
  "undefined",
  who.call(undefined) === globalThis,
  "plain",
  who() === globalThis,
);
console.log(
  who.call(7) instanceof Number,
  who.call("s") instanceof String,
  who.call(true) instanceof Boolean,
);
console.log(Object.prototype.toString.call(who.call(7)), who.call(7) === who.call(7));
const stable = (function () {
  const first = this;
  const second = this;
  return first === second;
}).call(5);
console.log("stable", stable);
const obj = {
  m() {
    return this;
  },
};
console.log(obj.m.call(7) instanceof Number);
function* gen() {
  yield this;
}
const first = gen.call(9).next().value;
console.log(typeof first, first instanceof Number, first.valueOf());
