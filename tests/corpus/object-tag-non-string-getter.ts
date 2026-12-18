class NumberTag {
  get [Symbol.toStringTag](): number {
    return 42;
  }
}
class BooleanTag {
  get [Symbol.toStringTag](): boolean {
    return true;
  }
}
class StringTag {
  get [Symbol.toStringTag](): string {
    return "Real";
  }
}
console.log("number tag", Object.prototype.toString.call(new NumberTag()));
console.log("boolean tag", Object.prototype.toString.call(new BooleanTag()));
console.log("string tag", Object.prototype.toString.call(new StringTag()));
console.log("number compare", (new NumberTag() as unknown) == "[object Object]");
console.log("boolean compare", (new BooleanTag() as unknown) == "[object Object]");
console.log("string compare", (new StringTag() as unknown) == "[object Real]");
