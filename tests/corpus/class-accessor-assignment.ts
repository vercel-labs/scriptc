// Assignment to a class instance's get/set accessor property runs the
// setter with Node's semantics: a plain assignment yields the assigned
// value, compound assignment and ++/-- read the getter once, evaluate the
// right side, then call the setter once. Covers a setter-only property, an
// inherited accessor, the bracket spelling, a throwing setter, an
// accessor-backed string append, and an object-literal accessor beside a
// class one. Node is the oracle byte-for-byte.

class Point {
  #x = 0;
  #trace: string[] = [];
  get x(): number {
    this.#trace.push("get");
    return this.#x;
  }
  set x(next: number) {
    this.#trace.push(`set:${next}`);
    this.#x = next;
  }
  written(): string {
    return this.#trace.join(",");
  }
}

const p = new Point();

// the assignment's value is the assigned value, not the getter's answer
const assigned = (p.x = 7);
console.log(assigned, p.x, p.written());

// compound: getter, right side, setter, in that order
const compounded = (p.x += 5);
console.log(compounded, p.x, p.written());

// ++/-- yield the old or the new value
console.log(p.x++, p.x, ++p.x, p.x, p.x--, p.x, --p.x, p.x);

// all remaining compound operators go through the pair once each
p.x = 8;
p.x -= 2;
p.x *= 3;
p.x /= 2;
p.x %= 5;
p.x **= 2;
p.x ??= 100;
console.log(p.x);

// the receiver expression runs once in a compound assignment
let receivers = 0;
function makePoint(): Point {
  receivers++;
  return new Point();
}
makePoint().x += 2;
console.log(receivers);

// a throwing setter is an ordinary catchable error at the assignment
class Guarded {
  set value(next: number) {
    if (next < 0) throw new RangeError(`negative:${next}`);
  }
}
const guarded = new Guarded();
try {
  guarded.value = -1;
  console.log("no");
} catch (e) {
  console.log((e as Error).message);
}
guarded.value = 1;
console.log("ok");

// a setter-only property accepts the write (the read is undefined in JS)
class Sink {
  seen = 0;
  set only(next: number) {
    this.seen = next * 2;
  }
}
const sink = new Sink();
sink.only = 4;
console.log(sink.seen);

// inherited accessors dispatch on the subclass instance
class Base {
  #v = 1;
  get value(): number {
    return this.#v;
  }
  set value(next: number) {
    this.#v = next;
  }
}
class Derived extends Base {}
const derived = new Derived();
derived.value = 9;
derived.value += 3;
derived.value++;
console.log(derived.value);
const baseView: Base = derived;
baseView.value = 20;
console.log(derived.value);

// the bracket spelling is the same property
const bracketed = new Point();
bracketed["x"] = 3;
bracketed["x"] += 4;
bracketed["x"]++;
console.log(bracketed.x);

// a string accessor appends through the setter, which shapes the stored text
class Label {
  stored = "";
  get text(): string {
    return this.stored;
  }
  set text(next: string) {
    this.stored = `${next}!`;
  }
}
const label = new Label();
label.text = "a";
label.text += "b";
label.text = label.text + "c";
console.log(label.text);

// an object-literal accessor over captured state takes the same writes
let boxes = 0;
const box = {
  b: 10,
  get x() {
    return boxes;
  },
  set x(next: number) {
    boxes = next * 2;
  },
};
const boxAssigned = (box.x = 5);
box.x += 1;
box.x++;
console.log(boxAssigned, box.x, boxes, box.b);
