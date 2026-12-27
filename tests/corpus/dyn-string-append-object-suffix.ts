// `text += value` on a dynamic-tier binding whose suffixes are plain objects
// and BigInts: the runtime runs ToPrimitive with the default hint and then
// ToString, an object's valueOf answers before its toString, a BigInt
// appends its digits, and a throwing conversion leaves the binding's text as
// it was while the exception propagates. No class here declares a conversion
// method, so `+` stays on the runtime's own string-append path.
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

  // valueOf answers a number, and the number's text is the suffix.
  let number: any = "";
  const counting = {
    valueOf(): number {
      note("valueOf");
      return 1250;
    },
  };
  number += counting;
  report("valueOf number", number);

  // A valueOf that answers an object leaves OrdinaryToPrimitive to toString.
  let text: any = "text:";
  const labelled = {
    valueOf(): any {
      note("valueOf object");
      return this;
    },
    toString(): string {
      note("toString");
      return "pink";
    },
  };
  text += labelled;
  report("valueOf object", text);

  // A valueOf that answers a string is the suffix as it stands.
  let word: any = "word:";
  const spelled = {
    valueOf(): string {
      note("valueOf string");
      return "spelled";
    },
    toString(): string {
      note("toString unreached");
      return "unreached";
    },
  };
  word += spelled;
  report("valueOf string", word);

  // BigInts append their decimal text.
  let big: any = "n=";
  big += 10n;
  big += -5n;
  big += 0n;
  report("bigint", big);

  // The primitives that run no conversion.
  let primitives: any = "";
  primitives += 1;
  primitives += true;
  primitives += null;
  primitives += undefined;
  primitives += "tail";
  report("primitives", primitives);

  // An array renders through ToString, and so does a plain object.
  let rendered: any = "a";
  rendered += [1, 2];
  rendered += {};
  rendered += { toString: () => "own" };
  report("rendered", rendered);

  // A throwing valueOf keeps the binding's text, runs no other member, and
  // leaves the conversion of the suffix to the exception.
  let kept: any = "kept";
  const brokenValueOf = {
    valueOf(): number {
      note("broken valueOf");
      throw new TypeError("no text");
    },
    toString(): string {
      note("broken toString");
      return "unreachable";
    },
  };
  try {
    kept += brokenValueOf;
  } catch (error) {
    console.log("throwing valueOf", kept, (error as Error).name, (error as Error).message, taken());
  }

  // A throwing toString after a valueOf that answered an object behaves the
  // same way.
  let untexted: any = "untexted";
  const brokenToString = {
    valueOf(): any {
      note("no-text valueOf");
      return this;
    },
    toString(): string {
      note("no-text toString");
      throw new RangeError("no string");
    },
  };
  try {
    untexted += brokenToString;
  } catch (error) {
    console.log(
      "throwing toString",
      untexted,
      (error as Error).name,
      (error as Error).message,
      taken(),
    );
  }

  // A symbol suffix is Node's TypeError, and the text survives it.
  let symbols: any = "symbols:";
  const marker: any = Symbol("s");
  try {
    symbols += marker;
  } catch (error) {
    console.log("symbol", symbols, (error as Error).name, (error as Error).message, taken());
  }

  // A binding that threw above still appends afterwards.
  let resumed: any = "";
  for (let i = 0; i < 3; i++) {
    resumed += counting;
    resumed += "|";
  }
  report("resumed", resumed);

  // A string another binding also holds is copied, not appended to.
  let shared: any = "ab";
  const alias: any = shared;
  shared += "cd";
  console.log("alias", shared, alias);

  // The text keeps growing in order across many appends.
  let counted: any = "";
  const piece = { valueOf: () => 7 };
  for (let i = 0; i < 40; i += 1) counted += piece;
  console.log("counted", String(counted).length, String(counted).slice(0, 4), taken());
}

main();
