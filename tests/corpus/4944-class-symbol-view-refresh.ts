const SYM = Symbol.for("tag");
class Item {
  [SYM] = "v1";
  name = "a";
}
const item = new Item();
const view: any = item;
console.log(view[SYM]);
item[SYM] = "v2";
console.log(view[SYM]);
const copy = { ...item };
console.log((copy as any)[SYM], (copy as any).name);
