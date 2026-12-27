import "./l3a.ts";
import "./l3b.ts";

let state: number = 2;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
