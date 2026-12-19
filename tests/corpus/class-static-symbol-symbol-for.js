const first = Symbol.for("fidelity.shared");
const second = Symbol.for("fidelity.shared");
class Flags {
  static [first] = "shared";
  static [Symbol.for("fidelity.other")] = "other";
}
console.log(first === second, Flags[second]);
console.log(Reflect.get(Flags, Symbol.for("fidelity.other")));
console.log(Object.getOwnPropertySymbols(Flags).length);
