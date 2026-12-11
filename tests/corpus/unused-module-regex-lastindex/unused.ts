import { re } from "./shared.ts";

const hit = re.test("aa");

export function unused(): boolean {
  return hit;
}
