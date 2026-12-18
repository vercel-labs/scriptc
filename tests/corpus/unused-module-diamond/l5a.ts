
let state: number = 5;
const table = { depth: state };

export function unused(): number {
  return table.depth + state;
}
