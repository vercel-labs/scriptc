// A program Error subclass's own `code` accessors are instance properties in
// Node: getters (own, inherited, and read through an `Error & { code? }`
// assertion) answer their value; a setter-only accessor and a static getter
// leave the instance read undefined.
class Getter extends Error {
  get code(): string {
    return "E_GET";
  }
}
class SetterOnly extends Error {
  set code(value: string) {
    void value;
  }
}
class Base extends Error {
  get code(): string {
    return "E_BASE";
  }
}
class Child extends Base {}
class Static extends Error {
  static get code(): string {
    return "E_STATIC";
  }
}
class Named extends Error {
  get name(): string {
    return "CUSTOM";
  }
  get message(): string {
    return "MSG";
  }
  get errno(): number {
    return 42;
  }
}
const getter = new Getter("m");
console.log("getter", (getter as Error & { code?: string }).code, getter.code);
const setter = new SetterOnly("m");
console.log("setter-only", (setter as Error & { code?: string }).code);
const child = new Child("m");
console.log("base-getter", (child as Error & { code?: string }).code, child.code);
const stat = new Static("m");
console.log("static", (stat as Error & { code?: string }).code);
const named = new Named("m");
console.log("named", named.name, named.message, named.errno, (named as Error & { errno?: number }).errno);
