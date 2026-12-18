// The same Proxies under `"use strict"`: writing through a frozen target
// throws Node's TypeError, while a writable target updates.
"use strict";
const mutableTarget = { length: 0 };
const mutable = new Proxy(mutableTarget, {});
mutable.length = 5;
mutable[2] = "x";
console.log(mutable.length, mutableTarget.length, mutable[2], mutableTarget[2]);

const frozenTarget = Object.freeze({ length: 0 });
const frozen = new Proxy(frozenTarget, {});
for (const [label, write] of [
  ["index", () => {
    frozen[0] = "y";
  }],
  ["length", () => {
    frozen.length = 3;
  }],
]) {
  try {
    write();
    console.log(label, "write ok");
  } catch (error) {
    console.log(label, "write threw", error.name, error.message);
  }
}
console.log(frozen[0], frozen.length, frozenTarget.length);
