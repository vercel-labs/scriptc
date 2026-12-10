// ToPropertyDescriptor decides accessor vs data by field presence
// (HasProperty), not by the value: an explicitly undefined `get` is present
// and must fail the callable check, an explicitly undefined `value` is a
// data field, and mixing accessor and data fields is invalid.
type Make = () => Record<string, unknown>;
const cases: ReadonlyArray<readonly [string, Make]> = [
  ["get-undefined", () => ({ get: undefined, configurable: true })],
  ["get-undefined-value", () => ({ get: undefined, value: 1 })],
  ["set-undefined", () => ({ set: undefined, configurable: true })],
  ["value-undefined", () => ({ value: undefined, writable: true, configurable: true })],
  ["enumerable-undefined", () => ({ enumerable: undefined, configurable: true })],
  ["empty", () => ({ configurable: true })],
  ["get-null", () => ({ get: null, configurable: true })],
  ["set-one", () => ({ set: 1, configurable: true })],
  ["get-one-value", () => ({ get: 1, value: 2, configurable: true })],
];
for (const [name, make] of cases) {
  const target: Record<string, unknown> = {};
  const handler = {
    getOwnPropertyDescriptor(_t: any, _k: any): any {
      return make();
    },
  };
  const proxy = new Proxy(target, handler);
  try {
    const d = Object.getOwnPropertyDescriptor(proxy, "x") as Record<string, unknown>;
    console.log(
      name,
      "data=" + ("value" in d),
      "value=" + String(d.value),
      "writable=" + String(d.writable),
      "enumerable=" + String(d.enumerable),
      "configurable=" + String(d.configurable),
    );
  } catch (error) {
    console.log(name, "error=" + (error as Error).message);
  }
}
