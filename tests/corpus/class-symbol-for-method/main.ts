// A class method keyed by a registry symbol (Symbol.for) lowers like any
// method: util.inspect runs the custom-inspect spelling, and a plain method
// beside it is unaffected.
import { inspect } from "node:util";

const KEY = Symbol.for("scriptc.test.other");

class Probe {
  #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `<redacted:${this.#value.length}>`;
  }
  [KEY](): string {
    return "registry";
  }
  plain(): string {
    return "plain";
  }
}

const probe = new Probe("abcd");
console.log(inspect(probe));
console.log(probe.plain());
