// A `this`-returning overload beside a numeric one: a super call keeps the
// resolved overload's result type, so the numeric call is not downcast.
class Base {
  m(): this;
  m(n: number): number;
  m(n?: number): any {
    return n === undefined ? this : n + 1;
  }
}

class Derived extends Base {
  numeric(): number {
    return super.m(41);
  }
}

console.log(new Derived().numeric());
