// Object.assign copies a class instance's own symbol-keyed fields along with
// its string fields: CopyDataProperties includes symbols. The copy is a plain
// object, the extra source adds a string field beside the copied symbols, and
// the spread-source form copies the same instance with its symbols.
const tag = Symbol.for("copy.tag");
const hidden = Symbol("copy.hidden");

class Item {
  [tag] = "first";
  [hidden] = 1;
  name = "widget";
}

const item = new Item();
const copy = Object.assign({}, item, { extra: 2 });
console.log(copy[tag], copy[hidden], copy.name, copy.extra);
console.log(Object.getOwnPropertySymbols(copy).length, Object.keys(copy).sort().join(","));
console.log(typeof copy, copy instanceof Item);

const spread = Object.assign({}, ...[item], { extra: 3 });
console.log(spread[tag], spread[hidden], spread.name, spread.extra);
