// Atomics.isLockFree applies ToNumber to its first argument and ignores the
// rest: a numeric string, booleans, null, undefined and a valueOf object
// answer through that conversion, a BigInt throws Node's TypeError, extra
// arguments still evaluate in order, a spread contributes its elements, and
// every argument evaluates exactly once.
const order = [];
const answer = (label, value) => console.log(label, value);
answer("string", Atomics.isLockFree("4"));
answer("true", Atomics.isLockFree(true));
answer("false", Atomics.isLockFree(false));
answer("null", Atomics.isLockFree(null));
answer("undefined", Atomics.isLockFree(undefined));
answer("none", Atomics.isLockFree());
answer("valueof", Atomics.isLockFree({ valueOf: () => 4 }));
try {
  Atomics.isLockFree(4n);
  answer("bigint", "no-throw");
} catch (error) {
  answer("bigint", `${error.name}:${error.message}`);
}
answer("extra", Atomics.isLockFree(4, 5));
answer("spread", Atomics.isLockFree(...[4]));
answer("spread-empty", Atomics.isLockFree(...[]));
answer("nan", Atomics.isLockFree(NaN));
answer("infinity", Atomics.isLockFree(Infinity));
answer("negative-zero", Atomics.isLockFree(-0));
answer("fraction", Atomics.isLockFree(4.5));
let converted = 0;
const counted = {
  valueOf: () => {
    converted += 1;
    return 2;
  },
};
answer("once", `${Atomics.isLockFree(counted)}:${converted}`);
const side1 = () => {
  order.push("first");
  return 4;
};
const side2 = () => {
  order.push("second");
  return 8;
};
answer("order", `${Atomics.isLockFree(side1(), side2())}:${order.join(",")}`);

// Read as a function value, the argument's ToNumber still runs once: the
// valueOf method (or its getter) is not observed once per comparison.
const member = /** @type {any} */ (Atomics.isLockFree);
let memberCount = 0;
const memberValue = {
  valueOf: () => {
    memberCount += 1;
    return 8;
  },
};
answer("member-once", `${member(memberValue)}:${memberCount}`);
let getterCount = 0;
const getterArg = {};
Object.defineProperty(getterArg, "valueOf", {
  get: () => {
    getterCount += 1;
    return () => 2;
  },
});
answer("member-getter", `${member(getterArg)}:${getterCount}`);
