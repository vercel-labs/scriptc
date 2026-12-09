// A static field read by an earlier static initializer answers undefined in
// Node; static storage is not widened, so the read stays refused.
class ByName {
  static a = ByName.b;
  static b = 2;
}

class ByThis {
  static a = this.b;
  static b = 2;
}

console.log(ByName.a, ByThis.a);
