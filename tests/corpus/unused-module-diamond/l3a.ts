import "./l4a.ts";
import "./l4b.ts";

let state: number = 3;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
