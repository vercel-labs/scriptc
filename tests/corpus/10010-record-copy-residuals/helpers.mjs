let getterReads = 0;
export function hiddenData() {
  const o = { visible: "1", secret: "x" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false, configurable: true });
  return o;
}
export function frozenHidden() {
  const o = { visible: "1", secret: "x" };
  Object.defineProperty(o, "secret", { value: "x", enumerable: false });
  return Object.freeze(o);
}
export function hiddenGetter() {
  const o = { visible: "1" };
  Object.defineProperty(o, "secret", { get: () => { getterReads++; return "g"; }, enumerable: false, configurable: true });
  return o;
}
export function getterReadCount() { return getterReads; }
export function visibleOnly() {
  return { visible: "2", other: "3" };
}
