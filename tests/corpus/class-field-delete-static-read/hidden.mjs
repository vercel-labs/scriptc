export function define(o) {
  Object.defineProperty(o, "demoted", { get: () => "acc", configurable: true });
}
export function drop(o) {
  delete o.native;
  delete o.demoted;
}
