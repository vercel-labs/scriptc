export class Item {
  text = "slot";
  count = 7;
}
export function dropText(o) {
  delete o.text;
}
export function dropCount(o) {
  delete o.count;
}
