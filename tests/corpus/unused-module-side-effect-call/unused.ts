import { touch } from "./helper.ts";

touch();
let state: number | undefined;

export function unused(): number {
  return (state ??= 1);
}
