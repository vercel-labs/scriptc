// `instanceof` against a class declared `extends Array` inside a function:
// every evaluation of the class creates its own class, so an instance built
// by one call of the factory is no instance of another call's class, while
// the class value of its own evaluation answers true.
function make(label: string) {
  class Rec extends Array<number> {
    tag = label;
  }
  const rec = new Rec();
  rec.push(1);
  const values: Rec[] = [rec];
  const first: Rec | undefined = values[0];
  return {
    rec,
    Rec,
    isTyped: (value: Rec) => value instanceof Rec,
    isAny: (value: any) => value instanceof Rec,
    // An element read is `Rec | undefined`.
    isFirst: (value: Rec | undefined) => value !== undefined && value instanceof Rec,
    // A plain array is no instance of the class.
    isPlain: (value: number[]) => value instanceof Rec,
    // The class value crosses as a value to a callee that only holds it.
    check: (cls: typeof Rec, value: any) => value instanceof cls,
  };
}

const a = make("a");
const b = make("b");

// The class value of the test's evaluation, compared with the class value the
// instance carries.
console.log("typed", a.isTyped(a.rec), a.isTyped(b.rec), b.isTyped(b.rec), b.isTyped(a.rec));
console.log("any", a.isAny(a.rec), a.isAny(b.rec), b.isAny(b.rec), b.isAny(a.rec));
console.log("direct", a.rec instanceof a.Rec, a.rec instanceof b.Rec);
console.log("boxed", (a.rec as any) instanceof a.Rec, (a.rec as any) instanceof b.Rec);

// A method result built through the class's species is an instance of the
// class that built it, and of no other evaluation's class.
const mappedA = a.rec.map((x) => x + 1);
const mappedB = b.rec.map((x) => x + 1);
console.log("species", mappedA instanceof a.Rec, mappedA instanceof b.Rec);
console.log("species", mappedB instanceof b.Rec, mappedB instanceof a.Rec);

// A plain array is no instance of either class.
const plain: number[] = [1, 2];
console.log("plain", a.isPlain(plain), b.isPlain(plain));

// A union arm (an element read is `Rec | undefined`).
console.log("union", a.isFirst(a.rec), a.isFirst(b.rec));

// The class value crosses as a value to a callee that only holds it.
console.log("passed", a.check(a.Rec, a.rec), a.check(b.Rec, a.rec), a.check(b.Rec, b.rec));

// A factory-returned constructor stored in a module-level identifier.
const Stored = make("stored").Rec;
const stamped = make("stamped").rec;
console.log("stored", stamped instanceof Stored, (stamped as any) instanceof Stored);
console.log("stored-own", a.rec instanceof Stored);

// The right operand is evaluated before the test, so its side effects and
// exceptions happen even when the instance's class already answers false.
let evaluations = 0;
function classValue() {
  evaluations += 1;
  return a.Rec;
}
const plainArray: number[] = [];
console.log("order", plainArray instanceof classValue(), evaluations);
console.log("order-own", a.rec instanceof classValue(), evaluations);

// A static Symbol.hasInstance hook answers before the class test, as in Node.
function hooked() {
  class Reject extends Array<number> {
    static [Symbol.hasInstance](value: unknown) {
      return false;
    }
  }
  class Accept extends Array<number> {
    static [Symbol.hasInstance](value: unknown) {
      return Array.isArray(value);
    }
  }
  const reject = new Reject();
  const list: Reject[] = [reject];
  const first: Reject | undefined = list[0];
  return {
    reject,
    Accept,
    Reject,
    // A union arm still asks the hook.
    isFirst: (value: Reject | undefined) => value !== undefined && value instanceof Reject,
  };
}
const h = hooked();
console.log("hook-reject", h.reject instanceof h.Reject, (h.reject as any) instanceof h.Reject);
console.log("hook-accept", ([] as any) instanceof h.Accept, h.reject instanceof h.Accept);
console.log("hook-union", h.isFirst(h.reject));

// `x.constructor` of an instance a factory returned.
console.log("constructor", a.rec.constructor.name, a.rec.constructor === a.rec.constructor);
console.log("constructor-other", a.rec.constructor === b.rec.constructor);

// A plain array reaches a subclass-typed slot through a checked conversion
// that checks only the element type: its `constructor` is Array, the read
// must not touch the subclass layout, and a real instance keeps the class.
function parse(label: string) {
  class Rec extends Array<number> {
    tag = label;
  }
  const parsed = JSON.parse("[1,2,3]") as Rec;
  const real = new Rec();
  return { parsed, real };
}
const p = parse("p");
console.log("parsed", p.parsed.constructor.name, p.real.constructor.name);
console.log("parsed-identity", p.parsed.constructor === p.real.constructor);

// The right operand of a module-level class test is evaluated too.
class ModuleRec extends Array<number> {}
let picks = 0;
function pickModule() {
  picks += 1;
  console.log("pick", picks);
  return ModuleRec;
}
const plainModule: number[] = [];
console.log("module-order", plainModule instanceof pickModule(), picks);
console.log("module-order-own", new ModuleRec() instanceof pickModule(), picks);
