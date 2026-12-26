// @ts-check
// A package's wildcard write through spread arguments: an instance passed in a
// spread array (a literal and a variable) or through a package constructor's
// spread, and one reached through Reflect.apply/construct, keeps its marks, so
// the replacement the package writes is what the later direct call answers.
import { replace, Holder } from "stub-spread";

class Worker {
  work() {
    return 1;
  }
  label() {
    return "worker";
  }
}

const viaLiteral = new Worker();
replace(...[viaLiteral], "work", () => 42);
console.log(viaLiteral.work());

const viaVariable = new Worker();
const args = [viaVariable];
replace(...args, "label", () => "replaced");
console.log(viaVariable.label());

const viaNew = new Worker();
new Holder(...[viaNew]).replace("work", () => 42);
console.log(viaNew.work());

const viaApply = new Worker();
Reflect.apply(replace, undefined, [viaApply, "work", () => 42]);
console.log(viaApply.work());

const mixed = new Worker();
replace(...[mixed, "label"], () => "mixed");
console.log(mixed.label());
