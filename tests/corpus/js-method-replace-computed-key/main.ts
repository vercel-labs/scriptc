// A method of an unchecked JavaScript dependency class replaced through a
// runtime-computed key: the call must reach the instance's own property, so
// the class's method names stay in the unknown-key census when a computed
// write can reach its instances.
import { Greeter } from "replace-pkg";

const greeter = new Greeter();
const key: string = "gre" + "et";
(greeter as any)[key] = () => "replaced";
console.log(greeter.greet());
console.log(greeter.greet());
console.log(typeof (greeter as any)[key]);
