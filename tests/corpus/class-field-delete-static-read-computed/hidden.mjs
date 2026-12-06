export class Tracked {
  text = "slot";
  count = 7;
  flag = true;
}
export class Plain {
  text = "plain";
  count = 11;
  flag = false;
}
export function remove(o, key) {
  delete o[key];
}
export function get(o, key) {
  return o[key];
}
