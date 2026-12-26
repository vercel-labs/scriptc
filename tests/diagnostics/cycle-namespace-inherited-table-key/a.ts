import * as ns from "./b.ts";

class Holder {
  [ns.Sub.Symbol.Key] = "value";
}

export function build(): string {
  return new Holder()[ns.Sub.Symbol.Key] as string;
}
