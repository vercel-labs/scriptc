export class Item {
  text = "slot";
  count = 7;
}
export function drop(o) {
  delete o.text;
  delete o.count;
}
