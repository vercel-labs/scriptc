import "./l2a.ts";
import "./l2b.ts";

let state: number = 1;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
