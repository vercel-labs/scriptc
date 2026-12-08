const baseKey = Symbol.for("base-key");
const extra = Symbol.for("extra-key");
class Base {
  [baseKey] = 0;
  static [Symbol.hasInstance](value) {
    return value instanceof Base;
  }
  /** @type {any} */
  static Symbol = { baseKey };
}
class Extended extends Base {
  /** @type {any} */
  static Symbol = Object.assign({}, Base.Symbol, { extra });
  [extra] = false;
}
const value = Object.assign(new Extended(), {});
console.log(Extended.Symbol.extra === extra, value[Extended.Symbol.extra]);
value[Extended.Symbol.extra] = true;
value[Base.Symbol.baseKey] = 7;
console.log(value[extra], value[Extended.Symbol.extra], value[baseKey], value[Base.Symbol.baseKey]);
const replacementExtra = Symbol.for("replacement-extra");
const replacementBase = Symbol.for("replacement-base");
const extendedTable = Extended.Symbol;
extendedTable.extra = replacementExtra;
Base.Symbol.baseKey = replacementBase;
console.log(value[Extended.Symbol.extra], value[extra], value[Base.Symbol.baseKey], value[baseKey]);
