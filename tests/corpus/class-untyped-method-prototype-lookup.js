// Untyped method calls and method reads on class instances, with and without
// own properties: an instance with no own property reads its methods from its
// class's prototype, an own property shadows the method until it is deleted,
// and a method replaced on the prototype reaches instances made before and
// after the replacement, including those of subclasses that inherit it.
class Base {
  constructor(n) {
    this.n = n;
  }
  greet(x) {
    return `base:${this.n}:${x}`;
  }
  label() {
    return `label:${this.n}`;
  }
}
class Child extends Base {
  greet(x) {
    return `child:${this.n}:${x}`;
  }
}
class Leaf extends Base {}

function call(o, x) {
  return o.greet(x);
}
function read(o) {
  return o.greet;
}

const values = [new Base(1), new Child(2), new Leaf(3)];
for (const v of values) {
  const method = read(v);
  console.log(call(v, "a"), typeof method, method.call(v, "r"), "greet" in v, v.label());
}

// Repeated calls on an instance that never gains an own property.
let joined = "";
for (let i = 0; i < 5; i++) joined += call(values[i % 3], i) + ";";
console.log(joined);

// An own property shadows the prototype method; deleting it restores the method.
const shadow = new Base(4);
shadow.greet = function (x) {
  return `own:${x}:${this.n}`;
};
console.log(call(shadow, "b"), read(shadow) === shadow.greet);
delete shadow.greet;
console.log(call(shadow, "c"), read(shadow) === Base.prototype.greet);

// An unrelated own property: the method still comes from the prototype chain.
const extra = new Child(5);
extra.tag = "t";
console.log(call(extra, "d"), extra.tag, read(extra) === Child.prototype.greet);

// A method replaced on the prototype after instances exist.
const before = new Leaf(6);
Base.prototype.greet = function (x) {
  return `replaced:${this.n}:${x}`;
};
console.log(call(before, "e"), call(new Leaf(7), "f"), call(new Child(8), "g"), call(values[0], "h"));
console.log(read(before) === Base.prototype.greet, read(values[1]) === Child.prototype.greet);

// Object.prototype methods through untyped calls.
for (const v of values) console.log(typeof v.toString(), v.hasOwnProperty("n"), v.hasOwnProperty("greet"));

// A missing method throws Node's TypeError.
try {
  values[0].missing();
} catch (error) {
  console.log(error.constructor.name, error.message);
}
