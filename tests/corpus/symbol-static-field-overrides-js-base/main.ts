import { Base, check } from "./base.js";
class Guard extends Base {
  static [check] = (value: unknown) => `wrapped:${value}`;
  static [Symbol.hasInstance](value: any) {
    return value?.ok === true;
  }
}
console.log(Guard[check]("x"));
const ctor: any = Guard;
console.log({ ok: true } instanceof ctor, { ok: false } instanceof ctor);
