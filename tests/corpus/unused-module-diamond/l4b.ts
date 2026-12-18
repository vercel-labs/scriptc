import "./l5a.ts";
import "./l5b.ts";

let state: number = 4;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
