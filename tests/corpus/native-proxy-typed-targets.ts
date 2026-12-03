// A native Proxy wraps a typed class instance or array capsule directly:
// trap-less reads forward through the materialized view, and traps observe
// and mutate the original typed value.
class Box {
  size = 1;
}
const box = new Box();
const boxed = new Proxy(box, {});
console.log(boxed.size);

const scaled = new Proxy(box, {
  set(target, key, value) {
    if (key === "size") target.size = value;
    return true;
  },
});
scaled.size = 4;
console.log(box.size, boxed.size);

const listed: any = new Proxy([1, 2, 3], {
  get(target, key) {
    return key === "total" ? target[0] + target[1] + target[2] : target[key as any];
  },
});
console.log(listed.length, listed[1], listed.total);
