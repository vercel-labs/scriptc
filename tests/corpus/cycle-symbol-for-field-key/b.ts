import { build } from "./a.ts";

export const KEY = Symbol.for("cycle.symbol.key");

export function start(): string {
  return build();
}
