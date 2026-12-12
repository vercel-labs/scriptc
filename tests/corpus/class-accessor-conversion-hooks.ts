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

const untyped: unknown[] = [label, hinted, both];
for (const value of untyped) console.log(String(value), `${value}`);
const loose: any[] = [amount, label, hinted, both];
for (const value of loose) console.log(+value, value + "", `${value}`, value * 2, value == 7);
