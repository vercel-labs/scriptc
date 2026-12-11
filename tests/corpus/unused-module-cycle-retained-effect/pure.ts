import { retained } from "./retained.ts";
import { side } from "./side.ts";

let state: number = 1;

export function unused(): number {
  return state + retained + side;
}
