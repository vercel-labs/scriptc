// module.isBuiltin takes one statically known module-name string. A spread
// cannot fill that slot, so the call form is refused by name (SC2020); the
// value passed at run time is not the issue here.
import { isBuiltin } from "node:module";

const names: [string] = ["fs"];
console.log(isBuiltin(...names));
