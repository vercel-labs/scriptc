// A class instance held in an untyped value takes expando properties. A name
// no declared field claims is the instance's own property in its property
// bag: reads, writes, `in`, hasOwnProperty and delete answer from the bag
// without building the instance's checked view, and the view a later read
// builds holds the same keys in the same order.
export {};

class Box {
  label: string;
  size: number;
  constructor(label: string, size: number) {
    this.label = label;
    this.size = size;
  }
}

const has = (value: any, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const box: any = new Box("first", 2);
console.log(typeof box, JSON.stringify(box), has(box, "extra"));

// A write of a new name, then a read of it.
box.extra = 7;
console.log(box.extra, "extra" in box, has(box, "extra"));
console.log(Object.keys(box).join(","));

// A second name keeps the write order.
box.more = "text";
console.log(Object.keys(box).join(","), box.more);

// A write of a declared field still lands in its native slot.
box.size = 5;
console.log(box.size, JSON.stringify(box));

// The view a reflection builds holds the declared fields, then the extras.
console.log(Object.getOwnPropertyNames(box).join(","));
console.log(Object.entries(box).map(([key, value]) => key + "=" + String(value)).join(","));

// Deleting an extra removes it, and a second delete of it changes nothing.
delete box.more;
console.log("more" in box, has(box, "more"), Object.keys(box).join(","));
delete box.absent;
console.log("absent" in box, Object.keys(box).join(","));

// An extra read after the delete is undefined, and the JSON agrees.
console.log(box.more, JSON.stringify(box));

// Names of Object.prototype keep their ordinary answers.
console.log(has(box, "toString"), has(box, "__proto__"), has(box, "hasOwnProperty"));
console.log("toString" in box, "valueOf" in box);

// The declared field keeps its slot value across the extras.
box.size = 9;
console.log(box.size, JSON.stringify(box));

// A name a class declares a field for never becomes an extra.
box.label = "second";
console.log(box.label, Object.keys(box).join(","), JSON.stringify(box));

// An instance that never took an extra reports only the fields it declared.
const bare: any = new Box("bare", 1);
console.log(has(bare, "extra"), Object.keys(bare).join(","), JSON.stringify(bare));
