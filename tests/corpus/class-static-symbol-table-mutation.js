// Mutating a static key table through Object.assign or an inheriting class
// replaces the key later reads use; the table is an ordinary mutable object.
const beforeDirect = Symbol("before-direct");
const afterDirect = Symbol("after-direct");
const beforeInherited = Symbol("before-inherited");
const afterInherited = Symbol("after-inherited");
class Base {
  static Symbol = { direct: beforeDirect, inherited: beforeInherited };
  [beforeDirect] = "direct-before";
  [afterDirect] = "direct-after";
  [beforeInherited] = "inherited-before";
  [afterInherited] = "inherited-after";
}
class Derived extends Base {}
const value = new Derived();
console.log(value[Base.Symbol.direct], value[Base.Symbol.inherited]);
Object.assign(Base.Symbol, { direct: afterDirect });
Derived.Symbol.inherited = afterInherited;
console.log(value[Base.Symbol.direct], value[Base.Symbol.inherited]);
