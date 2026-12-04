// A static Symbol table assembled with Object.assign still aliases stable
// module symbols: nested table reads write the same private layout slots.
const extra = Symbol.for("extra-key");
class Base {
  static Symbol = {};
  [extra] = false;
}
class Extended extends Base {
  static Symbol = Object.assign({}, Base.Symbol, { extra });
}
const value = new Extended();
console.log(value[extra]);
value[Extended.Symbol.extra] = true;
console.log(value[extra], value[Extended.Symbol.extra]);
