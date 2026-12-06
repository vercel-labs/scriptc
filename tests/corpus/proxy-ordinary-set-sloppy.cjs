// A Proxy without a set trap uses OrdinarySet on its target: a writable
// property updates, and a frozen target refuses; sloppy code ignores the
// refused write.
const mutableTarget = { length: 0 };
const mutable = new Proxy(mutableTarget, {});
mutable.length = 5;
mutable[2] = "x";
console.log(mutable.length, mutableTarget.length, mutable[2], mutableTarget[2]);

const frozenTarget = Object.freeze({ length: 0 });
const frozen = new Proxy(frozenTarget, {});
frozen[0] = "y";
frozen.length = 3;
console.log(frozen[0], frozen.length, frozenTarget.length);
