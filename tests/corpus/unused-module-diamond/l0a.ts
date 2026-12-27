import "./l1a.ts";
import "./l1b.ts";

let state: number = 0;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
