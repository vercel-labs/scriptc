// A package constructor stores an application instance and later replaces one
// of its methods through a computed key: the instance escaped into the
// package's untyped code at the constructor call, so the class keeps its
// marks and the replacement is what the call answers, as under Node.
import { Handler } from "stub-ctor";

class Worker {
  work(): number {
    return 1;
  }
  label(): string {
    return "worker";
  }
}

const w = new Worker();
const h = new Handler(w);
h.replace("work", () => 42);
console.log(w.work());
const w2 = new Worker();
new Handler(w2).replace("label", () => "replaced");
console.log(w2.label());
console.log(w.work(), w2.label());
