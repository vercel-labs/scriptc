// util.format's %s asks Node's hasBuiltInToString which toString a value
// reaches: an Error with no override reaches Error.prototype, a built-in
// owner, so %s inspects it — its stack — while a toString a subclass declares
// above it is the program's own conversion and String(arg) answers. Live
// stacks differ between the runtimes, so every error that inspects gets an
// assigned stack first; a converted error never reads its stack.
import { format, formatWithOptions } from "node:util";

class CustomError extends Error {
  override toString(): string {
    return "CUSTOM_ERROR";
  }
}

class NamedCustom extends CustomError {
  constructor(message: string) {
    super(message);
    this.name = "NamedCustom";
  }
}

class Wrapping extends Error {
  override toString(): string {
    return `wrapped(${super.toString()})`;
  }
}

class Coded extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
  override toString(): string {
    return `${this.name}(${this.code}): ${this.message}`;
  }
}

class Quiet extends Error {}

class QuietChild extends Quiet {}

const custom = new CustomError("boom");
console.log(format("%s", custom));
console.log(format("[%s]", custom));
console.log(format("%s/%s", custom, custom));
console.log(format("%s after", custom), format("before %s", custom));
console.log(formatWithOptions({}, "%s %s", custom, 1));
console.log(format("%s", new NamedCustom("named")));
console.log(format("%s", new Wrapping("boom")));
console.log(format("%s", new Coded("down", 503)));

// The same conversion through console's own %s.
console.log("%s", custom);
console.log("%s and %s", custom, new NamedCustom("again"));

// A subclass with no override keeps Error.prototype.toString — the built-in
// owner — so the value inspects at depth 0 instead of converting.
const quiet = new Quiet("shh");
quiet.stack = "Error: shh\n    at fake (file.ts:1:1)";
console.log(format("%s", quiet));
console.log(format("<%s>", quiet));
const child = new QuietChild("child");
child.stack = "Error: child\n    at fake (file.ts:2:2)";
console.log(format("%s", child));
console.log(format("%s %s", child, custom));

// An override reachable only through the base class converts as well.
class Derived extends Coded {
  constructor(message: string) {
    super(message, 1);
  }
}
const derived = new Derived("inherited");
console.log(format("%s", derived));

// Outside the error hierarchy, Symbol.toPrimitive is checked before toString:
// %s calls the hook with hint "string" even when the class declares both.
// (An Error subclass that may reach the hook is refused by name; see
// tests/diagnostics/util-format-error-to-primitive.ts.)
class PlainBoth {
  [Symbol.toPrimitive](hint: string): string {
    return `plain-hook:${hint}`;
  }
  toString(): string {
    return "PLAIN_BOTH";
  }
}
console.log(format("%s", new PlainBoth()));
console.log("%s", new PlainBoth());
