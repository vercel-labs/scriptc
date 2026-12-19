const key = Symbol("inherited");
class Base {
  static base = 1;
}
class Derived extends Base {}
Object.assign(Derived, { [key]: 2, extra: 3 });
console.log(Derived[key], Derived.extra, Derived.base);
console.log(key in Derived, Base[key]);
console.log(Object.getOwnPropertySymbols(Derived).length);
