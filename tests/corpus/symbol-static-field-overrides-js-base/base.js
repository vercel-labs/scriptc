export const check = Symbol.for("auth.check");
export class Base {
  static [check](value) {
    return "base:" + value;
  }
}
