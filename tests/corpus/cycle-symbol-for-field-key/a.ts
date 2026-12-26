import { KEY } from "./b.ts";

class Holder {
  [KEY] = "value";
}

export function build(): string {
  return new Holder()[KEY] as string;
}
