class A {
  constructor(v) {
    this.x = v;
  }
  name() {
    return "A" + this.x;
  }
}
class B {
  constructor(v) {
    this.y = v;
  }
  name() {
    return "B" + this.y;
  }
}
class C {
  constructor(v) {
    this.x = v;
  }
  name() {
    return "C" + this.x;
  }
}
class D extends A {
  constructor(v) {
    super(v);
  }
}

const names = (classes) => classes.map((X) => new X(1).name()).join(",");

let base = [A, B, C];
console.log("base:", names(base));

var variable = [A, B, C];
console.log("var:", names(variable));

export const exported = [A, B, C];
console.log("export:", names(exported));

const two = [A, B];
let spread = [...two, C];
console.log("spread:", names(spread));

let derived = [A, B, D];
console.log("derived:", names(derived));

class Holder {
  xs = [A, B, C];
}
console.log("field:", names(new Holder().xs));

class StaticHolder {
  static xs = [A, B, C];
}
console.log("static:", names(StaticHolder.xs));

let pushed = [A, B];
pushed.push(C);
console.log("push:", names(pushed));

let mixed = [A, B, C, null, 1];
console.log(
  "mixed:",
  mixed
    .filter((X) => typeof X === "function")
    .map((X) => new X(1).name())
    .join(","),
);

let nested = [{ k: A }, { k: B }, { k: C }];
console.log(
  "nested:",
  nested.map((o) => new o.k(1).name()).join(","),
);

let pair = [A, C];
console.log("pair:", names(pair));

function inside() {
  let local = [A, B, C];
  return names(local);
}
console.log("function:", inside());

let instances = [new A(1), new B(1), new C(1)];
console.log(
  "instances:",
  instances.map((value) => value.name()).join(","),
);
