export function makeHidden() {
  const o = { visible: "1" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false });
  return o;
}
export function makeFrozenHidden() {
  const o = { visible: "1" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false });
  return Object.freeze(o);
}
export function makeHiddenGetter() {
  const o = { visible: "1" };
  Object.defineProperty(o, "secret", { get: () => "x", enumerable: false });
  return o;
}
export function makeSymbol() {
  const o = { visible: "1" };
  o[Symbol("s")] = "x";
  return o;
}
