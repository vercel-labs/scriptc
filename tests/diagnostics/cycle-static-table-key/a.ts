import { Table } from "./b.ts";

class Holder {
  [Table.Symbol.Key] = "value";
}

export function build(): string {
  return new Holder()[Table.Symbol.Key] as string;
}
