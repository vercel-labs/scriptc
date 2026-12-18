// A generic instantiation whose body hands the type argument to a function
// with a concrete parameter type: the parameter guard throws the TypeError
// the callee's WebIDL-style check throws, caught by name here.
import { through } from "./generic.js";
console.log("through", through("s"));
console.log("through", through(2));
