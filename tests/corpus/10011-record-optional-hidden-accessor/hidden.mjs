export function hiddenGetter() {
  const o = { visible: "g" };
  Object.defineProperty(o, "secret", { get: () => "s", enumerable: false, configurable: true });
  return o;
}
export function hiddenUndefined() {
  const o = { visible: "u" };
  Object.defineProperty(o, "secret", { get: () => undefined, enumerable: false, configurable: true });
  return o;
}
export function hiddenData() {
  const o = { visible: "d" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false, configurable: true });
  return o;
}
export function plain() {
  return { visible: "p", secret: "s" };
}
export function missing() {
  return { visible: "m" };
}
