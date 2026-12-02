// A package runtime that exports a variable holding a differently named
// class: the declaration's name reaches the runtime binding, and the class a
// program builds through it must be the one the binding holds, not another
// class in the package that happens to carry the declared name.
import { Widget } from "./api.js";
import "./unrelated.js";
const made = Widget.make();
const direct = new Widget();
console.log(made.label(), direct.label());
