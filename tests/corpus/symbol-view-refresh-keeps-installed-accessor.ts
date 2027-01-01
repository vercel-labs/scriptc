// A getter installed on a class's own symbol field through
// Object.defineProperty is the property the checked view answers with, so a
// refresh of that view keeps the whole accessor: it must still run, and a
// copy made through the refreshed view must read it, not the native field.
const SYM = Symbol.for("scriptc:view-refresh-accessor");
class Box {
  static [SYM] = 7;
  static count = 1;
}
const view: any = Box;
let reads = 0;
Object.defineProperty(view, SYM, {
  get(): any {
    reads += 1;
    return "get:" + String(view.count);
  },
  enumerable: true,
  configurable: true,
});
Box.count = 2;
const spread = { ...view };
console.log(spread[SYM], reads, view[SYM], reads, Box.count);
