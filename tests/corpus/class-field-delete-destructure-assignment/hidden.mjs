export class Item {
  text = "slot";
  list = [1, 2];
}
export function dropText(o) {
  delete o.text;
}
export function dropList(o) {
  delete o.list;
}
