import { Sub } from "./b.ts";

class Holder {
  [Sub.Symbol.Key] = "value";
}

export function build(): string {
  return new Holder()[Sub.Symbol.Key] as string;
}
