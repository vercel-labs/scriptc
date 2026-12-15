// A runtime-key write through an object-typed receiver. Every class instance
// is assignable to `object`, so the ancestry walk also visits the package's
// cyclic heritage (never evaluated) and must terminate.
import { Greeter, unused } from "replace-pkg";

void unused;
const instance = new Greeter();
const view: object = instance;
const key: string = "gre" + "et";
(view as Record<string, unknown>)[key] = () => "replaced";
console.log(instance.greet());
