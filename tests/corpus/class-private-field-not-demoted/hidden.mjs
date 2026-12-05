export function install(o) {
  Object.defineProperty(o, "#secret", { get: () => "leaked", enumerable: true, configurable: true });
}
