import { build } from "./a.ts";

export class Table {
  static readonly Symbol = {
    Key: Symbol.for("cycle.table.key"),
  };
}

export function start(): string {
  return build();
}
