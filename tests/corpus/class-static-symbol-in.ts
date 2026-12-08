// A stable symbol key tests through the static-member inheritance chain.
const kind = Symbol.for("kind");
class Base {
  static [kind] = "base";
}
class Sub extends Base {}
console.log(kind in Base, kind in Sub);
console.log(Base[kind], Sub[kind]);
