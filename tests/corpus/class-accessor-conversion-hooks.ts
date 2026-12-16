// String(x), template literals, `+` and unary plus run Node's ToPrimitive
// protocol through conversion hooks that prototype getters define: a getter
// named toString, valueOf or [Symbol.toPrimitive] answers the function the
// conversion then calls, read once per conversion.
class Label {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  get toString(): () => string {
    return () => `label:${this.text}`;
  }
}
const label = new Label("a");
console.log(String(label), `${label}`, label + "", "<" + label + ">");

class Amount {
  reads = 0;
  cents: number;
  constructor(cents: number) {
    this.cents = cents;
  }
  get valueOf(): () => number {
    this.reads++;
    return () => this.cents;
  }
}
const amount = new Amount(1250);
console.log(+amount, Number(amount), amount + "", `${amount}`, amount.reads);

class Hinted {
  get [Symbol.toPrimitive](): (hint: string) => string | number {
    return (hint) => (hint === "number" ? 42 : `hint:${hint}`);
  }
}
const hinted = new Hinted();
console.log(String(hinted), `${hinted}`, hinted + "", +hinted, Number(hinted));

class Both {
  get toString(): () => string {
    return () => "both-string";
  }
  get valueOf(): () => number {
    return () => 7;
  }
}
const both = new Both();
console.log(String(both), `${both}`, both + "", +both);

class Mixed {
  get toString(): () => string {
    return () => "12.5";
  }
}
const mixed = new Mixed();
console.log(+mixed, Number(mixed) * 2);

class Base {
  get toString(): () => string {
    return () => "base";
  }
}
class Derived extends Base {
  override get toString(): () => string {
    return () => "derived";
  }
}
class Plain extends Base {}
const items: Base[] = [new Base(), new Derived(), new Plain()];
for (const item of items) console.log(String(item), `${item}`, "+" + item);

let calls = 0;
class Counted {
  get toString(): () => string {
    calls++;
    return () => `c${calls}`;
  }
}
const counted = new Counted();
console.log(`${counted}-${counted}`, calls);

class Thrower {
  get toString(): () => string {
    throw new Error("getter ran");
  }
}
try {
  console.log(String(new Thrower()));
} catch (e) {
  console.log("caught", (e as Error).message);
}

// ToPrimitive calls the function a getter answers with the object as
// `this`, so an ordinary function (not an arrow) reads the instance.
class Named {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  get toString(): (this: Named) => string {
    return function (this: Named) {
      return `named:${this.name}`;
    };
  }
}
const named = new Named("n");
console.log(String(named), `${named}`, named + "", "<" + named + ">");
function makeNamed(name: string): Named {
  calls++;
  return new Named(name);
}
console.log(String(makeNamed("once")), calls);

class Measured {
  cents = 250;
  get valueOf(): (this: Measured) => number {
    return function (this: Measured) {
      return this.cents / 100;
    };
  }
}
const measured = new Measured();
console.log(+measured, Number(measured), measured + "", `${measured}`);

class Tagged {
  tag = "t";
  get [Symbol.toPrimitive](): (this: Tagged, hint: string) => string | number {
    return function (this: Tagged, hint: string) {
      return hint === "number" ? this.tag.length : `${this.tag}:${hint}`;
    };
  }
}
const tagged = new Tagged();
console.log(String(tagged), `${tagged}`, tagged + "", +tagged);

class NamedBase {
  name = "base";
  get toString(): (this: NamedBase) => string {
    return function (this: NamedBase) {
      return `base:${this.name}`;
    };
  }
}
class NamedDerived extends NamedBase {
  override name = "derived";
}
const namedItems: NamedBase[] = [new NamedBase(), new NamedDerived()];
for (const item of namedItems) console.log(String(item), `${item}`);

const untyped: unknown[] = [label, hinted, both, named, tagged];
for (const value of untyped) console.log(String(value), `${value}`);
const loose: any[] = [amount, label, hinted, both, named, measured, tagged];
for (const value of loose) console.log(+value, value + "", `${value}`, value * 2, value == 7);

// ToPrimitive calls the function on the object it read, so a getter that
// replaces the field or variable the operand came from does not change the
// `this` the hook receives. Each line prints the hook's answer next to what
// the getter stored in the operand's place.
class Swapped {
  label: string;
  constructor(label: string) {
    this.label = label;
  }
  get toString(): (this: Swapped) => string {
    slot.value = new Swapped("replacement");
    return function (this: Swapped) {
      return `saw:${this.label}`;
    };
  }
}
const slot: { value: Swapped } = { value: new Swapped("first") };
console.log(String(slot.value), slot.value.label);
slot.value = new Swapped("second");
console.log(`${slot.value}`, slot.value.label);
slot.value = new Swapped("third");
console.log(slot.value + "", slot.value.label);

class Moved {
  label: string;
  constructor(label: string) {
    this.label = label;
  }
  get valueOf(): (this: Moved) => number {
    moved = new Moved("replacement");
    return function (this: Moved) {
      return this.label.length;
    };
  }
}
let moved = new Moved("first");
console.log(+moved, moved.label);
moved = new Moved("second");
console.log(Number(moved), moved.label);
moved = new Moved("third");
console.log(moved + "", moved.label);
