import { build } from "./a.ts";

class Table {
  static readonly Symbol = {
    Key: Symbol.for("cycle.inherited.key"),
  };
}

export class Sub extends Table {}

export function start(): string {
  return build();
}
