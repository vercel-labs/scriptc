// A computed write on a subclass instance replaces an inherited method of an
// unchecked JavaScript base class: the reachability walk must follow the
// subclass's prototype chain, so the base class's method names join the
// unknown-key census.
import { Greeter } from "replace-pkg";

class Sub extends Greeter {
  [key: string]: unknown;
  subOnly(): void {}
}

const sub = new Sub();
const key: string = "gre" + "et";
sub[key] = () => "replaced";
console.log(sub.greet());
