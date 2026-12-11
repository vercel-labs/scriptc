// Assignment to a TypeScript class's static get/set accessor property:
// a plain write calls the setter with the class as `this`, and compound
// assignment and ++/-- read the getter once, evaluate the right side, then
// call the setter once. Covers an inherited static accessor, the `this`
// spelling inside a static method, the bracket spelling, a setter-only
// static property, a throwing setter, and the assignment's value. Node is
// the oracle byte-for-byte.

class Counter {
  static #count = 0;
  static #trace: string[] = [];
  static get count(): number {
    Counter.#trace.push("get");
    return Counter.#count;
  }
  static set count(next: number) {
    Counter.#trace.push(`set:${next}`);
    Counter.#count = next;
  }
  static written(): string {
    return Counter.#trace.join(",");
  }
}

// the assignment's value is the assigned value, not the getter's answer
const assigned = (Counter.count = 4);
console.log(assigned, Counter.count, Counter.written());

// compound: getter, right side, setter, in that order
const compounded = (Counter.count += 3);
console.log(compounded, Counter.count, Counter.written());

// ++/-- yield the old or the new value
console.log(Counter.count++, Counter.count, ++Counter.count, Counter.count);
console.log(Counter.count--, Counter.count, --Counter.count, Counter.count);

// the remaining compound operators, and a string right side that does not
// append: the getter answers a number
Counter.count = 10;
Counter.count -= 2;
Counter.count *= 3;
Counter.count /= 2;
Counter.count %= 5;
Counter.count **= 2;
Counter.count ??= 100;
console.log(Counter.count);

// the bracket spelling is the same property
Counter["count"] = 2;
Counter["count"] += 5;
Counter["count"]++;
console.log(Counter.count);

// `this` inside a static method names the class the method runs for
class Named {
  static #value = 1;
  static get value(): number {
    return Named.#value;
  }
  static set value(next: number) {
    Named.#value = next;
  }
  static bump(by: number): number {
    this.value += by;
    this.value++;
    return this.value;
  }
}
console.log(Named.bump(4), Named.value);

// an inherited static accessor runs with the subclass as its receiver
class Root {
  static #n = 0;
  static get n(): number {
    return Root.#n;
  }
  static set n(next: number) {
    Root.#n = next;
  }
}
class Child extends Root {}
Child.n = 6;
Child.n += 2;
Child.n++;
console.log(Child.n, Root.n);

// a receiver-dependent inherited static accessor reads and writes the
// class it is reached through
class SharedRoot {
  static base = 1;
  static get level(): number {
    return this.base;
  }
  static set level(next: number) {
    this.base = next;
  }
}
class SharedChild extends SharedRoot {
  static base = 10;
}
SharedChild.level += 1;
SharedChild.level++;
console.log(SharedChild.level, SharedRoot.level);

// a setter-only static property accepts the write
class Sink {
  static last = 0;
  static set only(next: number) {
    Sink.last = next * 2;
  }
}
Sink.only = 5;
console.log(Sink.last);

// a throwing static setter is an ordinary catchable error
class Guarded {
  static set only(next: number) {
    if (next < 0) throw new RangeError(`negative:${next}`);
  }
}
try {
  Guarded.only = -2;
  console.log("no");
} catch (e) {
  console.log((e as Error).message);
}
Guarded.only = 2;
console.log("ok");
