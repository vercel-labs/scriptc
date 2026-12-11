import { Base } from "./base.ts";

export class Derived extends Base {
  twice(): number {
    return this.value() * 2;
  }
}
