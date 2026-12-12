// A generic method reached through a type alias or an interface alias
// dispatches to the value Node holds, while a receiver typed as the class
// itself keeps its static call.
class Counter {
  count = 0;
  bump<T>(value: T): T {
    this.count++;
    return value;
  }
}

interface Bumper {
  count: number;
  bump<T>(value: T): T;
}

type CounterAlias = Counter;

const viaClass = new Counter();
console.log(viaClass.bump("a"), viaClass.count);

const viaAlias: CounterAlias = new Counter();
console.log(viaAlias.bump(2), viaAlias.count);

const viaInterface: Bumper = new Counter();
console.log(viaInterface.bump(true), viaInterface.count);

const nullProto: Record<string, number> = Object.create(null);
nullProto.a = 1;
console.log(Object.getPrototypeOf(nullProto), JSON.stringify(nullProto));
