class Base {
  static who() {
    return "base";
  }
}
class Sub extends Base {
  static who() {
    return "sub";
  }
}
exports.Cls = Base;
exports.Sub = Sub;
