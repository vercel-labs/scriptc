import { shared } from "./shared.ts";

export function first(): number {
  return shared[0]!;
}
