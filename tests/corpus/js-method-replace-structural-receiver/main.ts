// A computed write through a structural supertype can still reach an
// unchecked JavaScript class's instance: the class instance is assignable to
// the receiver type, so its methods must stay in the unknown-key census.
// (The reverse assignability, the receiver type to the class, says nothing.)
import { Greeter } from "replace-pkg";

const greeter = new Greeter();
const view: Record<string, any> = greeter;
const key: string = "gre" + "et";
view[key] = () => "replaced";
console.log(greeter.greet(), view.greet());
