// The same write through an array-typed field a dynamic store filled with a
// class instance: the field store is not a dynamic key store, so the
// instance keeps its own `length` property.
class Gadget2 {
  tag = "gadget";
}
class Tray {
  items: unknown[] = [];
}

const tray = new Tray();
const gadget: any = new Gadget2();
tray.items = gadget;
tray.items.length = 3;
const held: any = tray.items;
console.log("field", held.length, Object.keys(held).join(","), "length" in held);
