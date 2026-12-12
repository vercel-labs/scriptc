export function makeHidden() {
  const o = { visible: "1", secret: "x" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false });
  return o;
}
export function makeGetter() {
  const o = { visible: "1", secret: "g" };
  Object.defineProperty(o, "secret", { get: () => "g", enumerable: false });
  return o;
}
export function makeSymbol() {
  const o = { visible: "1" };
  o[Symbol("s")] = "x";
  return o;
}
export function makeHiddenSymbol() {
  const o = { visible: "1" };
  Object.defineProperty(o, Symbol("s"), { value: "x", enumerable: false });
  return o;
}
