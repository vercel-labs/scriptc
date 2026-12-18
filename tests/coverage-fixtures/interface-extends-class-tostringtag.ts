/* An interface that extends a class carrying a `get [Symbol.toStringTag]()`
 * is that class's instance. projects/scriptc-gaps msg_ecdb2388: before the
 * fix the interface never mapped, and a parameter or return of it was refused
 * with SC2001 naming no member. */
class A {
  get [Symbol.toStringTag](): string {
    return "A";
  }
  u: number = 1;
}
export interface B extends A {}
export function f(b: B): B {
  return b;
}
console.log(f(new A()).u);
