// Reads through a namespace import while the imported module is still
// evaluating throw Node's temporal-dead-zone ReferenceError. A re-exported
// binding reports its exported property name, and the error names each
// shape's own spelling; an initialized binding reads normally.
import { deferred, classRead, aliasRead, typeofRead, typeofAlias, three } from "./early.ts";

console.log(deferred);
console.log(classRead);
console.log(aliasRead);
console.log(typeofRead);
console.log(typeofAlias);
console.log(three);
