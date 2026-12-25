const key = Symbol("alpha");
class Registry {
  static [key] = 42;
  static label() {
    return "registry";
  }
}
const symbols = Object.getOwnPropertySymbols(Registry);
console.log(symbols.length, symbols[0] === key);
console.log(Registry[key], key in Registry);
console.log(Reflect.get(Registry, key));
const descriptor = Object.getOwnPropertyDescriptor(Registry, key);
console.log(
  descriptor.value,
  descriptor.writable,
  descriptor.enumerable,
  descriptor.configurable,
);
const view = Registry;
console.log(view[key], "label" in view);
