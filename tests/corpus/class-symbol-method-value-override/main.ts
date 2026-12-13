const K = Symbol.for("override-k");
const J = Symbol("override-j");

class Base {
  [K](): string {
    return "base-k";
  }
  [J](): string {
    return "base-j";
  }
}

class Sub extends Base {
  [K](): string {
    return "sub-k";
  }
  [J](): string {
    return "sub-j";
  }
}

const base: Base = new Sub();
const k = base[K];
const j = base[J];
console.log(k.call(base), j.call(base));
