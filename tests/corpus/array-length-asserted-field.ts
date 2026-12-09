// A class instance reaches an array-typed storage slot through `any`: an
// explicit assertion, a dynamic field store, a value-position assignment and
// a subclass store all leave the slot holding the instance. A later `.length`
// write is then an ordinary own property of the instance, whose fields keep
// their values and key order, as in Node.
class Gadget {
  tag = "gadget";
}
class Tray {
  items: unknown[] = [];
}
class Holder {
  list: unknown[] = [];
}
class Gauge {
  length = 1.5;
}
class Base {
  slots: unknown[] = [];
}
class Sub extends Base {}

const tray = new Tray();
const gadget: any = new Gadget();
(tray as any).items = gadget;
tray.items.length = 3;
const held: any = tray.items;
console.log("dynamic-field", held.length, Object.keys(held).join(","), "length" in held);

const holder = new Holder();
const unknownValue: unknown = new Gadget();
holder.list = unknownValue as unknown[];
holder.list.length = 2;
const asserted: any = holder.list;
console.log("asserted-field", asserted.length, Object.keys(asserted).join(","), "length" in asserted);

const gauge: any = new Gauge();
function assignInExpression(): void {
  let slots: unknown[] = [];
  const replace = (): void => {
    const kept = (slots = gauge);
  };
  replace();
  slots.length = 4;
  console.log("expression", slots.length, gauge.length, Object.keys(gauge).join(","));
}
assignInExpression();

const sub = new Sub();
sub.slots = gauge;
(sub as Base).slots.length = 5;
const throughBase: any = (sub as Base).slots;
console.log("subclass", throughBase.length, gauge.length, Object.keys(gauge).join(","));
