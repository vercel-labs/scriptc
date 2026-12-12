export function make() {
  const o = { visible: "v" };
  Object.defineProperty(o, "secret", { value: "s", enumerable: false, configurable: true });
  return o;
}
