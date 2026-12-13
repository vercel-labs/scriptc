// A method replaced on a class prototype by a memoizing getter (the lazily
// bound method pattern): reading it through an instance runs the getter with
// that instance as `this`, so each instance caches its own value and the
// shared prototype keeps the accessor. Covers untyped method calls with and
// without arguments, method reads, and an Error subclass whose prototype
// `toString` is an accessor.
let made = 0;

class Counter {
  constructor(id) {
    this.id = id;
    this.ticks = 0;
  }
  tick() {}
  label(prefix) {
    return `${prefix}:${this.id}`;
  }
}
Object.defineProperty(Counter.prototype, "tick", {
  configurable: true,
  get() {
    made++;
    const self = this;
    const bound = function () {
      self.ticks++;
    };
    Object.defineProperty(this, "tick", { value: bound, configurable: true });
    return bound;
  },
});
Object.defineProperty(Counter.prototype, "label", {
  configurable: true,
  get() {
    made++;
    const self = this;
    const bound = function (prefix) {
      return `memo:${prefix}:${self.id}`;
    };
    Object.defineProperty(this, "label", { value: bound, configurable: true });
    return bound;
  },
});

function tick(o) {
  o.tick();
}
function label(o, prefix) {
  return o.label(prefix);
}
function read(o) {
  return o.label;
}

const a = new Counter("a");
const b = new Counter("b");
tick(a);
tick(a);
tick(b);
console.log(a.ticks, b.ticks, made);
console.log(label(a, "x"), label(b, "y"), label(a, "z"), made);
console.log(
  Object.hasOwn(a, "tick"),
  Object.hasOwn(b, "tick"),
  Object.hasOwn(a, "label"),
  Object.hasOwn(b, "label"),
);
console.log(read(a) !== read(b), read(a)("r"), read(b)("r"));
console.log(
  typeof Object.getOwnPropertyDescriptor(Counter.prototype, "tick").get,
  typeof Object.getOwnPropertyDescriptor(Counter.prototype, "label").get,
);

// A fresh instance gets its own cache, never one left on the prototype.
const c = new Counter("c");
tick(c);
console.log(c.ticks, a.ticks, b.ticks, label(c, "w"), made);

// An Error subclass whose prototype toString is a memoizing accessor.
class AppError extends Error {
  constructor(code) {
    super(`code ${code}`);
    this.code = code;
  }
  toString() {
    return "plain";
  }
}
Object.defineProperty(AppError.prototype, "toString", {
  configurable: true,
  get() {
    made++;
    const self = this;
    const bound = function () {
      return `AppError#${self.code}`;
    };
    Object.defineProperty(this, "toString", { value: bound, configurable: true });
    return bound;
  },
});
const e1 = new AppError(1);
const e2 = new AppError(2);
console.log(String(e1), `${e2}`, made);
console.log(Object.hasOwn(e1, "toString"), Object.hasOwn(e2, "toString"));
console.log(typeof Object.getOwnPropertyDescriptor(AppError.prototype, "toString").get);
