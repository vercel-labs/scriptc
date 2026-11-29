import * as Command from "./command.ts";

export function double(n: number): number {
  return n * 2;
}
export const tag: string = "view";
export var count: number = 7;
export class Widget {
  v = 4;
}
export default function make(): number {
  return 9;
}
export { renamed as alias } from "./shared.ts";
export const useCommand = (): number => Command.total;
