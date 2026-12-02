// A package replaces an application instance's methods through an untyped
// parameter: the class's instances escape into the package's code, so its
// methods stay checked and the call answers Node's replacement.
import { override } from "stub-override";

class Worker {
  work(): number {
    return 1;
  }
  label(): string {
    return "worker";
  }
}

const worker = new Worker();
override(worker, "work", () => 42);
console.log(worker.work());
const second = new Worker();
override(second, "label", () => "replaced");
console.log(second.label());
console.log(worker.work(), second.label());
