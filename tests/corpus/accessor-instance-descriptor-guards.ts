"use strict";
// An own property a program defines on a class instance answers reads and
// writes before the class's prototype accessor, as Node's [[Get]] and [[Set]]
// do: an own data property shadows the getter and setter, an own accessor
// runs, and an own non-writable or frozen property refuses the write with a
// TypeError in strict code. Object.freeze alone leaves an inherited setter
// writable, since it freezes only the instance's own properties.
class Box {
  #v = 1;
  get x(): number {
    return this.#v;
  }
  set x(v: number) {
    this.#v = v;
  }
}

const readonly = new Box();
Object.defineProperty(readonly, "x", { value: 100, writable: false, configurable: true });
try {
  readonly.x = 200;
  console.log("readonly assigned");
} catch (e) {
  console.log("readonly threw", (e as Error).name);
}
console.log("readonly read", readonly.x);

const writable = new Box();
Object.defineProperty(writable, "x", { value: 5, writable: true });
writable.x = 6;
console.log("writable read", writable.x);

const own = new Box();
let seen = -1;
Object.defineProperty(own, "x", {
  configurable: true,
  get() {
    return 7;
  },
  set(v: number) {
    seen = v;
  },
});
own.x = 5;
console.log("own accessor", seen, own.x);

const getterOnly = new Box();
Object.defineProperty(getterOnly, "x", { get: () => 8, configurable: true });
try {
  getterOnly.x = 9;
  console.log("getter-only assigned");
} catch (e) {
  console.log("getter-only threw", (e as Error).name);
}
console.log("getter-only read", getterOnly.x);

const frozen = new Box();
Object.defineProperty(frozen, "x", { value: 9, writable: true, configurable: true });
Object.freeze(frozen);
try {
  frozen.x = 3;
  console.log("frozen assigned");
} catch (e) {
  console.log("frozen threw", (e as Error).name);
}
console.log("frozen read", frozen.x);

const plain = new Box();
Object.freeze(plain);
plain.x = 3;
console.log("plain frozen setter", plain.x);

const mapped = new Box();
Object.defineProperties(mapped, { x: { value: 11, writable: false } });
try {
  mapped.x += 4;
  console.log("defineProperties assigned");
} catch (e) {
  console.log("defineProperties threw", (e as Error).name);
}
console.log("defineProperties read", mapped.x);
