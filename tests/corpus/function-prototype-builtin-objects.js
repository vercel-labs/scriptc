// A function's `prototype` may be any object, builtin instances included.
// `instanceof` compares the value's prototype chain with that object: an
// ordinary object never matches a builtin prototype, while values of that
// builtin kind still reach Object.prototype. A non-object prototype throws
// a TypeError where the test runs.

function F() {}

const protos = {
  typedArray: new Uint8Array(4),
  arrayBuffer: new ArrayBuffer(4),
  map: new Map(),
  set: new Set(),
  date: new Date(0),
  regexp: /x/,
  fn: function () {},
  boxedNumber: Object(1),
  boxedString: Object("s"),
};
for (const [name, prototype] of Object.entries(protos)) {
  F.prototype = prototype;
  console.log(name, ({} instanceof F));
}

F.prototype = {};
console.log(
  "builtin values",
  new Uint8Array(2) instanceof F,
  new ArrayBuffer(2) instanceof F,
  new Map() instanceof F,
  new Set() instanceof F,
  new Date(0) instanceof F,
  /x/ instanceof F,
  function () {} instanceof F,
  Object(1) instanceof F,
);

F.prototype = Object.prototype;
console.log(
  "Object.prototype",
  new Uint8Array(2) instanceof F,
  new Date(0) instanceof F,
  new Map() instanceof F,
  ({} instanceof F),
  Object.create(null) instanceof F,
);

F.prototype = Object.getPrototypeOf(new Map());
console.log("map prototype", new Map() instanceof F);
F.prototype = Function.prototype;
console.log("function prototype", (function () {}) instanceof F, (() => 1) instanceof F);

let thrown = "";
F.prototype = 1;
try {
  ({}) instanceof F;
} catch (e) {
  thrown += e.constructor.name;
}
F.prototype = null;
try {
  ({}) instanceof F;
} catch (e) {
  thrown += " " + e.constructor.name;
}
console.log("non-object", thrown);
