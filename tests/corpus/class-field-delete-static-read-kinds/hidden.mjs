class Owner {
  constructor(name) {
    this.name = name;
  }
}
export class Item {
  text = "slot";
  count = 7;
  flag = true;
  ref = { id: 1 };
  list = [1, 2];
  owner = new Owner("first");
  mix = process.env.SCRIPTC_KIND_MIX === "string" ? "s" : 1;
  maybe = process.env.SCRIPTC_KIND_MIX === "string" ? "v" : undefined;
}
export function dropLiteral(o) {
  delete o.text;
  delete o.count;
  delete o.flag;
  delete o.ref;
  delete o.list;
  delete o.owner;
  delete o.mix;
  delete o.maybe;
}
export function dropItem(o, key) {
  delete o[key];
}
export function readItem(o, key) {
  return o[key];
}
