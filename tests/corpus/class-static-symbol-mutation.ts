// Stable symbol-keyed static fields mutate the constructor's reflective
// table, including a well-known Symbol.hasInstance hook that stays the
// instanceof hook.
const key = Symbol.for("mutable-static");
class Token {
  static [key] = "before";
  static [Symbol.hasInstance](value: unknown) {
    return false;
  }
}
function read(cls: typeof Token) {
  return cls[key];
}
console.log(read(Token));
Token[key] = "after";
console.log(read(Token), Token[key]);
console.log(new Token() instanceof Token);
