// `instanceof` over a function's prototype walks the value's prototype
// chain, so a Proxy's getPrototypeOf trap runs: a trap that throws, and a
// trap that violates the non-extensible-target invariant, must abort the
// test with the exception, exactly as Node does. A quiet false would let a
// deny-style check continue.

function F() {}
F.prototype = {};

const target = Object.preventExtensions({});
const lying = new Proxy(target, {
  getPrototypeOf() {
    return {};
  },
});
try {
  console.log("invariant", lying instanceof F);
} catch (error) {
  console.log("invariant", error.constructor.name);
}

const throwing = new Proxy(
  {},
  {
    getPrototypeOf() {
      throw new RangeError("trap boom");
    },
  },
);
try {
  console.log("trap", throwing instanceof F);
} catch (error) {
  console.log("trap", error.constructor.name, error.message);
}

const honest = new Proxy(Object.preventExtensions({}), {
  getPrototypeOf(t) {
    return Object.getPrototypeOf(t);
  },
});
console.log("honest", honest instanceof F, ({}) instanceof F, Object.create(F.prototype) instanceof F);
