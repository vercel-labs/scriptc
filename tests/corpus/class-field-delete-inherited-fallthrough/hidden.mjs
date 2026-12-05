export function define(o) {
  Object.defineProperty(o, "removable", { get: () => 7, configurable: true });
}
export function drop(o) {
  delete o.name;
}
export function report(o) {
  console.log("read", o.name, "own", Object.hasOwn(o, "name"));
}
