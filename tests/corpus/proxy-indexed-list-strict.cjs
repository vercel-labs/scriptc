// The same read-only Proxy-backed list under `"use strict"`: a falsish set
// trap throws Node's TypeError for the property, and the failed write leaves
// the collection unchanged.
"use strict";
const items = ["alpha", "beta"];
const target = {
  length: items.length,
  item(index) {
    return index >= 0 && index < items.length ? items[index] : null;
  },
};
const list = new Proxy(target, {
  get(t, key, receiver) {
    const index = typeof key === "string" ? Number(key) : NaN;
    if (Number.isInteger(index) && String(index) === key) {
      return index < items.length ? items[index] : undefined;
    }
    return Reflect.get(t, key, receiver);
  },
  set() {
    return false;
  },
});
console.log(list[0], list[1], list.length);
for (const write of [
  () => {
    list[2] = "gamma";
  },
  () => {
    list[0] = "omega";
  },
  () => {
    list.length = 9;
  },
]) {
  try {
    write();
    console.log("write ok");
  } catch (error) {
    console.log("write threw", error.name, error.message);
  }
}
console.log(list[0], list[2], list.length, items.join(","));
