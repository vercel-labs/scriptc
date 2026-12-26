import { aVar, aDestruct } from "./a.ts";
export const bVal = String(aVar);
export function readA() {
  return `${aVar}:${aDestruct}`;
}
