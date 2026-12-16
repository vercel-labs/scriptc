// Number.parseInt whose text is a checked-dynamic value and whose radix the
// call site did not pin down to a number. Node evaluates both arguments
// before parseInt converts either, so the radix expression runs before the
// text's ToString, and the parse then reads the radix it saw: the text
// converts with ToString, then the radix with ToNumber (parseInt trims that
// number with ToInt32). A radix that is a string, a boolean, null or missing
// coerces like any ToNumber argument instead of being refused.
const trace: string[] = [];

class Text {
  private readonly body: string;
  constructor(body: string) {
    this.body = body;
  }
  toString(): string {
    trace.push("toString");
    return this.body;
  }
}

function text(value: string): unknown {
  trace.push("text");
  return new Text(value);
}

function radixOf(value: number): number {
  trace.push("radix");
  return value;
}

// The radix expression runs before the text's ToString.
console.log(Number.parseInt(text("ff") as any, radixOf(16)), trace.join(","));

// A radix read after the text's ToString would be too late: Node evaluates
// both arguments first, so the parse sees radix 10 here and answers NaN.
trace.length = 0;
let current = 10;
class Changer {
  toString(): string {
    trace.push("toString");
    current = 16;
    return "ff";
  }
}
const changer: unknown = new Changer();
console.log(Number.parseInt(changer as any, current), current, trace.join(","));

// Coercing radixes: a dynamic value, a string literal, a string variable, a
// boolean, null, undefined, and numbers that ToInt32 trims.
const env = JSON.parse('{"HEX":"1010","RADIX":"16","N":2}');
const radixName = "16";
console.log(Number.parseInt(env.HEX, env.RADIX), Number.parseInt(env.HEX, env.N));
console.log(Number.parseInt(env.HEX, "16" as any), Number.parseInt(env.HEX, radixName as any));
console.log(Number.parseInt(env.HEX, true as any), Number.parseInt(env.HEX, null as any));
console.log(Number.parseInt(env.HEX, env.MISSING), Number.parseInt(env.HEX, undefined as any));
console.log(Number.parseInt(env.HEX, (2.9 as any)), Number.parseInt(env.HEX, (Infinity as any)));

// A radix the call site pins to a number, and the parse with no radix at all.
console.log(Number.parseInt(env.HEX, 2), Number.parseInt(env.HEX));
