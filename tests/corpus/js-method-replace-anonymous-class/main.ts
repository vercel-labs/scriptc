// A computed write through a structural view replaces an anonymous JavaScript
// class's method. The census must reach the class expression by its
// declaration: an anonymous class has no name to resolve a symbol from.
import { Anonymous } from "replace-pkg";

const instance = new Anonymous();
const view: Record<string, any> = instance;
const key: string = "gre" + "et";
view[key] = () => "replaced";
console.log(instance.greet());
