// `text += value` on a dynamic-tier binding whose suffixes are class
// instances: the value's ToPrimitive runs with the default hint before its
// ToString, an object's Symbol.toPrimitive member wins over valueOf, which
// wins over toString, a BigInt appends its digits, and a throwing conversion
// leaves the binding's text as it was while the exception propagates. A
// string another binding also holds is never appended to in place.
//
// A class that declares a conversion method moves the program's dynamic `+`
// onto the compiler's conversion path, which calls the class's own members
// before the operator runs; dyn-string-append-object-suffix pins the same
// behavior on the runtime's path for a program with no such class.
function main(): void {
  const log: string[] = [];

  function note(what: string): void {
    log.push(what);
  }

  function taken(): string {
    const out = log.join(",");
    log.length = 0;
    return out;
  }

  function report(label: string, value: any): void {
    console.log(label, value, taken());
  }

  class Money {
    cents: number;
    constructor(cents: number) {
      this.cents = cents;
    }
    valueOf(): number {
      note("valueOf");
      return this.cents;
    }
    toString(): string {
      note("toString");
      return `$${this.cents}`;
    }
  }

  // The default hint runs valueOf, and the number it answers is the text.
  let money: any = "";
  money += new Money(1250);
  report("money", money);
  money += new Money(5);
  report("money again", money);

  // A valueOf that answers an object leaves OrdinaryToPrimitive to toString.
  class Label {
    text: string;
    constructor(text: string) {
      this.text = text;
    }
    valueOf(): any {
      note("valueOf object");
      return this;
    }
    toString(): string {
      note("toString label");
      return this.text;
    }
  }
  let label: any = "label:";
  label += new Label("pink");
  report("label", label);

  // Symbol.toPrimitive receives the default hint and wins over both members.
  class Hinted {
    [Symbol.toPrimitive](hint: string): any {
      note(`toPrimitive ${hint}`);
      return hint === "default" ? "hinted" : 1;
    }
  }
  let hinted: any = "";
  hinted += new Hinted();
  report("hinted", hinted);

  // BigInts append their decimal text.
  let big: any = "n=";
  big += 10n;
  big += -5n;
  report("bigint", big);

  // The primitives that run no user code.
  let primitives: any = "";
  primitives += 1;
  primitives += true;
  primitives += null;
  primitives += undefined;
  primitives += "tail";
  report("primitives", primitives);

  // An array and a plain object: ToPrimitive answers an object, so ToString
  // renders it.
  let objects: any = "a";
  objects += [1, 2];
  objects += { valueOf: () => 3 };
  objects += {};
  report("objects", objects);

  // A throwing valueOf keeps the binding's text and runs no other member.
  class Broken {
    valueOf(): number {
      note("broken valueOf");
      throw new TypeError("no text");
    }
    toString(): string {
      note("broken toString");
      return "unreachable";
    }
  }
  let kept: any = "kept";
  try {
    kept += new Broken();
  } catch (error) {
    console.log("throwing valueOf", kept, (error as Error).name, (error as Error).message, taken());
  }

  // A throwing toString after a valueOf that answers an object behaves the
  // same way.
  class NoText {
    valueOf(): any {
      note("no-text valueOf");
      return this;
    }
    toString(): string {
      note("no-text toString");
      throw new RangeError("no string");
    }
  }
  let untexted: any = "untexted";
  try {
    untexted += new NoText();
  } catch (error) {
    console.log("throwing toString", untexted, (error as Error).name, (error as Error).message, taken());
  }

  // A symbol operand is Node's TypeError, and so is a Symbol.toPrimitive that
  // answers one.
  let symbols: any = "symbols:";
  const marker: any = Symbol("s");
  try {
    symbols += marker;
  } catch (error) {
    console.log("symbol", symbols, (error as Error).name, (error as Error).message, taken());
  }
  class SymbolAnswer {
    [Symbol.toPrimitive](): symbol {
      note("toPrimitive symbol");
      return Symbol("answered");
    }
  }
  try {
    symbols += new SymbolAnswer();
  } catch (error) {
    console.log("symbol answer", symbols, (error as Error).name, (error as Error).message, taken());
  }

  // A Symbol.toPrimitive that answers an object is the spec's TypeError.
  class ObjectAnswer {
    [Symbol.toPrimitive](): object {
      note("toPrimitive object");
      return {};
    }
  }
  let answered: any = "answered:";
  try {
    answered += new ObjectAnswer();
  } catch (error) {
    console.log("object answer", answered, (error as Error).name, (error as Error).message, taken());
  }

  // A binding that threw above still appends afterwards.
  let resumed: any = "";
  for (let i = 0; i < 3; i++) {
    resumed += new Money(i);
    resumed += "|";
  }
  report("resumed", resumed);

  // A string another binding also holds is copied, not appended to.
  let shared: any = "ab";
  const alias: any = shared;
  shared += "cd";
  console.log("alias", shared, alias);

  // The suffix's conversion runs once per append, not once per operand.
  let once: any = "";
  const counted: any = new Money(7);
  once += counted;
  report("counted", once);
}

main();
