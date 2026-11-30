// The dynamic call-through is the ONLY read of each producer: the answer
// must survive without a second read site boxing it, for a sync and an async
// guard, an object member, a getter, a wrapper and a reflective apply.

/** @type {() => void} */
const sync = () => 42;
function guard(check) {
  return check({ path: "/admin" });
}
console.log("sync", guard(sync) ? "denied" : "allowed");

/** @type {() => void} */
const asyncValue = async () => 42;
async function asyncGuard(check) {
  return check({ path: "/admin" });
}
asyncGuard(asyncValue).then((v) => console.log("async", v ? "denied" : "allowed"));

const member = {
  /** @type {() => void} */
  f: () => 42,
};
console.log("member", guard(member.f) ? "denied" : "allowed");

const getter = {
  get f() {
    /** @type {() => void} */
    const inner = () => 42;
    return inner;
  },
};
console.log("getter", guard(getter.f) ? "denied" : "allowed");

/** @type {() => void} */
const wrapped = () => 42;
function through(fn) {
  return fn();
}
console.log("wrapper", through(wrapped) ? "denied" : "allowed");

/** @type {() => void} */
const reflected = () => 42;
console.log("reflect", Reflect.apply(reflected, null, []) ? "denied" : "allowed");
