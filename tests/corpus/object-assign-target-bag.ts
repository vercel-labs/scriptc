// Object.assign writes into its target. For a class instance boxed into a
// dynamic value those properties live in the instance's property bag, so the
// unused-bag elision must count an Object.assign target as a bag writer:
// dropping the bag would make the assigned properties read as undefined.
class Box {
  n = 0;
}
const box: any = new Box();
Object.assign(box, { n: 2, extra: 1 });
console.log(box.n, box.extra, Object.keys(box).join(","), JSON.stringify(box));
Object.assign(box, { extra: 3 });
console.log(box.extra, JSON.stringify(box), Object.isFrozen(box));
