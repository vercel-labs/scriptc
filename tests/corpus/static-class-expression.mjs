var Base = class Base extends Error {
  static matches(value) {
    return value instanceof Base;
  }
};
var Child = class Child extends Base {
  static matches(value) {
    return value instanceof Child;
  }
};
function check(value) {
  console.log(Base.matches(value), Child.matches(value));
}
check(null);
check(new Base("base"));
check(new Child("child"));
