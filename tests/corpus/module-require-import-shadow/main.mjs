/* A DEFAULT IMPORT named `module` is the program's own loader, not Node's
 * CommonJS module object: its `require` is an ordinary method of the
 * imported object. Destructured and member bindings taken from its result
 * are the object's members — the compiler's builtin member tables only
 * claim bindings that come from the module object's own require. */
import module from "./policy.mjs";

const { readFileSync } = module.require("fs");
console.log(readFileSync("x"));

const inspect = module.require("util").inspect;
console.log(inspect("z"));

console.log(typeof module.require, typeof module);
